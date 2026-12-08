//! Which tailnet addresses get an app-presence probe, and when.

use std::collections::{HashMap, HashSet};
use std::net::Ipv4Addr;
use std::time::{Duration, Instant};

pub(crate) const DISCOVERY_COOLDOWN: Duration = Duration::from_secs(30);
pub(crate) const PROBE_CONCURRENCY: usize = 4;
const SWEEP_BUDGET: usize = 16;
/// Eligible candidates are real tailnet devices only (service nodes are excluded
/// before scheduling), so a short cap lets a colleague who comes online appear
/// within about two minutes without meaningful traffic.
const MAX_BACKOFF: Duration = Duration::from_secs(2 * 60);

#[derive(Default)]
pub(crate) struct ProbeSchedule {
    attempts: HashMap<Ipv4Addr, Attempt>,
    priority: HashSet<Ipv4Addr>,
}

struct Attempt {
    last: Instant,
    due: Instant,
    failures: u32,
}

impl ProbeSchedule {
    /// A valid inbound app discovery request is a hint, not proof that its
    /// listener is reachable. Retry it once per reservation window at most.
    pub(crate) fn request_probe(&mut self, ip: Ipv4Addr, now: Instant) -> bool {
        if let Some(attempt) = self.attempts.get_mut(&ip) {
            if now.saturating_duration_since(attempt.last) < DISCOVERY_COOLDOWN {
                return false;
            }
            attempt.due = now;
        }
        // Match the bounded hint channel; selection also prunes stale entries.
        if self.priority.len() < 64 {
            self.priority.insert(ip);
        }
        true
    }
    /// Continue a bounded backlog promptly, but never spin on an empty sweep.
    /// A modest in-memory wakeup also notices peers lost by the route monitor;
    /// this does not query the OS or Tailscale service.
    pub(crate) fn retry_delay(
        &self,
        eligible: &HashSet<Ipv4Addr>,
        confirmed: &HashSet<Ipv4Addr>,
        now: Instant,
    ) -> Duration {
        eligible
            .iter()
            .filter(|ip| !confirmed.contains(ip))
            .map(|ip| {
                self.attempts
                    .get(ip)
                    .map_or(Duration::ZERO, |a| a.due.saturating_duration_since(now))
            })
            .min()
            .unwrap_or(DISCOVERY_COOLDOWN)
            .clamp(Duration::from_secs(1), DISCOVERY_COOLDOWN)
    }

    /// Oldest attempts first: a large tailnet cannot starve later addresses.
    /// Confirmed live peers are maintained separately by the route monitor.
    #[cfg(any(not(target_os = "windows"), test))]
    pub(crate) fn select(
        &mut self,
        eligible: &HashSet<Ipv4Addr>,
        confirmed: &HashSet<Ipv4Addr>,
        now: Instant,
    ) -> Vec<Ipv4Addr> {
        self.select_admitted(eligible, confirmed, now, |_| true)
    }

    /// Admission can separately cap unresolved service-node candidates without
    /// allowing them to starve known colleague addresses later in the queue.
    pub(crate) fn select_admitted(
        &mut self,
        eligible: &HashSet<Ipv4Addr>,
        confirmed: &HashSet<Ipv4Addr>,
        now: Instant,
        mut admit: impl FnMut(Ipv4Addr) -> bool,
    ) -> Vec<Ipv4Addr> {
        self.attempts.retain(|ip, _| eligible.contains(ip));
        self.priority
            .retain(|ip| eligible.contains(ip) && !confirmed.contains(ip));
        let mut candidates: Vec<_> = eligible
            .iter()
            .copied()
            .filter(|ip| !confirmed.contains(ip))
            .filter(|ip| {
                self.attempts
                    .get(ip)
                    .is_none_or(|attempt| attempt.due <= now)
            })
            .collect();
        candidates.sort_by_key(|ip| {
            (
                !self.priority.contains(ip),
                self.attempts.get(ip).map(|a| a.last),
                *ip,
            )
        });
        candidates.retain(|ip| admit(*ip));
        candidates.truncate(SWEEP_BUDGET);
        // Reserve immediately so an interrupted probe cannot cause a hot retry.
        for ip in &candidates {
            self.priority.remove(ip);
            let failures = self.attempts.get(ip).map_or(0, |a| a.failures);
            self.attempts.insert(
                *ip,
                Attempt {
                    last: now,
                    due: now + DISCOVERY_COOLDOWN,
                    failures,
                },
            );
        }
        candidates
    }

    pub(crate) fn record(&mut self, ip: Ipv4Addr, success: bool, now: Instant) {
        let Some(attempt) = self.attempts.get_mut(&ip) else {
            return;
        };
        attempt.failures = if success {
            0
        } else {
            attempt.failures.saturating_add(1)
        };
        let delay = DISCOVERY_COOLDOWN
            .saturating_mul(1 << attempt.failures.min(5))
            .min(MAX_BACKOFF);
        attempt.due = now + delay;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_timer_is_bounded_and_new_addresses_take_priority() {
        let now = Instant::now();
        let old = Ipv4Addr::new(100, 64, 0, 1);
        let new = Ipv4Addr::new(100, 64, 0, 2);
        let mut eligible = HashSet::from([old]);
        let confirmed = HashSet::new();
        let mut schedule = ProbeSchedule::default();
        assert_eq!(
            schedule.retry_delay(&eligible, &confirmed, now),
            Duration::from_secs(1)
        );
        schedule.select(&eligible, &confirmed, now);
        schedule.record(old, false, now);
        assert_eq!(
            schedule.retry_delay(&eligible, &confirmed, now),
            DISCOVERY_COOLDOWN
        );
        eligible.insert(new);
        assert_eq!(schedule.select(&eligible, &confirmed, now), [new]);
        assert_eq!(
            schedule.retry_delay(&HashSet::new(), &confirmed, now),
            DISCOVERY_COOLDOWN
        );
    }

    #[test]
    fn reciprocal_hint_cannot_bypass_probe_reservation_or_create_a_peer() {
        let now = Instant::now();
        let ip = Ipv4Addr::new(100, 64, 0, 1);
        let eligible = HashSet::from([ip]);
        let mut schedule = ProbeSchedule::default();
        schedule.select(&eligible, &HashSet::new(), now);
        schedule.record(ip, false, now);
        assert!(!schedule.request_probe(ip, now + Duration::from_secs(1)));
        assert!(
            schedule
                .select(&eligible, &HashSet::new(), now + Duration::from_secs(1))
                .is_empty()
        );
        assert!(schedule.request_probe(ip, now + DISCOVERY_COOLDOWN));
        assert!(
            schedule
                .select(&eligible, &eligible, now + DISCOVERY_COOLDOWN)
                .is_empty()
        );
        assert_eq!(
            schedule.select(&eligible, &HashSet::new(), now + DISCOVERY_COOLDOWN),
            [ip]
        );
        assert!(!schedule.request_probe(ip, now + DISCOVERY_COOLDOWN));
    }

    #[test]
    fn capped_unknown_admission_does_not_starve_known_candidates() {
        let now = Instant::now();
        let eligible: HashSet<_> = (1..=40).map(|n| Ipv4Addr::new(100, 64, 0, n)).collect();
        let mut schedule = ProbeSchedule::default();
        let mut unknown_budget = 4;
        let selected = schedule.select_admitted(&eligible, &HashSet::new(), now, |ip| {
            if ip.octets()[3] >= 30 {
                return true;
            }
            if unknown_budget == 0 {
                return false;
            }
            unknown_budget -= 1;
            true
        });
        assert_eq!(selected.iter().filter(|ip| ip.octets()[3] < 30).count(), 4);
        assert!(selected.contains(&Ipv4Addr::new(100, 64, 0, 40)));
        assert!(selected.len() <= SWEEP_BUDGET);
    }

    #[test]
    fn reciprocal_hint_prioritizes_a_friend_without_bypassing_unknown_budget() {
        let now = Instant::now();
        let eligible: HashSet<_> = (1..=200).map(|n| Ipv4Addr::new(100, 64, 0, n)).collect();
        let friend = Ipv4Addr::new(100, 64, 0, 200);
        let mut schedule = ProbeSchedule::default();
        assert!(schedule.request_probe(friend, now));
        let mut budget = 4;
        let selected = schedule.select_admitted(&eligible, &HashSet::new(), now, |_| {
            if budget == 0 {
                return false;
            }
            budget -= 1;
            true
        });
        assert_eq!(selected.len(), 4);
        assert_eq!(selected[0], friend);
        assert!(!schedule.priority.contains(&friend));
        assert!(!schedule.request_probe(friend, now));
        for ip in &eligible {
            schedule.request_probe(*ip, now);
        }
        assert!(schedule.priority.len() <= 64);
        schedule.select(&HashSet::new(), &HashSet::new(), now);
        assert!(schedule.priority.is_empty());
    }

    #[test]
    fn sweep_budget_is_fair_and_excludes_confirmed_peers() {
        let now = Instant::now();
        let eligible: HashSet<_> = (1..=40).map(|n| Ipv4Addr::new(100, 64, 0, n)).collect();
        let confirmed = HashSet::from([Ipv4Addr::new(100, 64, 0, 1)]);
        let mut schedule = ProbeSchedule::default();
        let mut attempted = HashSet::new();
        for cycle in 0..3 {
            let selected = schedule.select(&eligible, &confirmed, now + DISCOVERY_COOLDOWN * cycle);
            assert!(selected.len() <= SWEEP_BUDGET);
            assert!(selected.iter().all(|ip| !confirmed.contains(ip)));
            attempted.extend(selected);
        }
        assert_eq!(attempted.len(), 39);
    }

    #[test]
    fn failures_back_off_exponentially_and_success_resets_delay() {
        let ip = Ipv4Addr::new(100, 64, 0, 1);
        let eligible = HashSet::from([ip]);
        let mut now = Instant::now();
        let mut schedule = ProbeSchedule::default();
        for seconds in [60, 120, 120, 120] {
            assert_eq!(schedule.select(&eligible, &HashSet::new(), now), vec![ip]);
            schedule.record(ip, false, now);
            let delay = Duration::from_secs(seconds);
            assert!(
                schedule
                    .select(
                        &eligible,
                        &HashSet::new(),
                        now + delay - Duration::from_millis(1)
                    )
                    .is_empty()
            );
            now += delay;
        }
        assert_eq!(schedule.select(&eligible, &HashSet::new(), now), vec![ip]);
        schedule.record(ip, true, now);
        assert!(schedule.select(&eligible, &HashSet::new(), now).is_empty());
        assert_eq!(
            schedule.select(&eligible, &HashSet::new(), now + DISCOVERY_COOLDOWN),
            vec![ip]
        );
    }

    #[test]
    fn departed_candidates_are_pruned_and_lost_confirmed_peers_can_retry() {
        let ip = Ipv4Addr::new(100, 64, 0, 1);
        let eligible = HashSet::from([ip]);
        let now = Instant::now();
        let mut schedule = ProbeSchedule::default();
        schedule.select(&eligible, &HashSet::new(), now);
        schedule.record(ip, true, now);
        assert!(
            schedule
                .select(&eligible, &eligible, now + DISCOVERY_COOLDOWN)
                .is_empty()
        );
        assert_eq!(
            schedule.select(&eligible, &HashSet::new(), now + DISCOVERY_COOLDOWN),
            vec![ip]
        );
        schedule.select(&HashSet::new(), &HashSet::new(), now);
        assert!(schedule.attempts.is_empty());
        assert_eq!(schedule.select(&eligible, &HashSet::new(), now), vec![ip]);
    }
}
