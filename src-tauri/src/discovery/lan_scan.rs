//! The same-LAN TCP scans. mDNS can be lost or polluted by VPN/virtual
//! interfaces; these probe only this machine's /24 and recover peers by their
//! UUID handshake: periodically for whoever answers, and on demand for one
//! peer whose known routes all failed.

use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::sync::Notify;
use tokio::time;
use tokio_util::sync::CancellationToken;

use super::netif::get_local_ipv4;
use super::registry::PeerRegistry;
use super::sweep::{SWEEP_WIDTH, Sweep};
use crate::events::{self, LogLevel};
use crate::identity::{normalize_uuid, short_id};
use crate::wire::probe::{self, probe_peer_id};

/// How long a peer that a full /24 sweep did not find is not swept for again.
/// A sweep takes about 11 s (253 hosts, 16 at a time, 700 ms each). The
/// periodic LAN scan runs every 30 s and, with mDNS, finds a peer that comes
/// back, so sweeping again for every queued message only delays each failure.
const SWEEP_NEGATIVE_TTL: Duration = Duration::from_secs(30);
/// Peers remembered as not found. Ids come from the UI, so the memory is capped.
const SWEEP_MEMORY_LIMIT: usize = 256;

/// Peers that a recent /24 sweep did not find.
#[derive(Default)]
pub(super) struct SweepMemory {
    failed: std::sync::Mutex<HashMap<String, Instant>>,
}

impl SweepMemory {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Instant>> {
        self.failed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// True when a sweep for `peer_id` failed less than `SWEEP_NEGATIVE_TTL` ago.
    pub(super) fn recently_failed(&self, peer_id: &str, now: Instant) -> bool {
        self.lock()
            .get(peer_id)
            .is_some_and(|failed_at| now.saturating_duration_since(*failed_at) < SWEEP_NEGATIVE_TTL)
    }

    pub(super) fn record_failure(&self, peer_id: &str, now: Instant) {
        let mut failed = self.lock();
        failed
            .retain(|_, failed_at| now.saturating_duration_since(*failed_at) < SWEEP_NEGATIVE_TTL);
        if failed.len() >= SWEEP_MEMORY_LIMIT
            && let Some(oldest) = failed
                .iter()
                .min_by_key(|(_, failed_at)| **failed_at)
                .map(|(id, _)| id.clone())
        {
            failed.remove(&oldest);
        }
        failed.insert(peer_id.to_string(), now);
    }

    pub(super) fn clear(&self, peer_id: &str) {
        self.lock().remove(peer_id);
    }
}

/// A /24 sweep sends this device's UUID to every address that answers. That
/// is acceptable on a private (RFC 1918) or link-local network; on a public
/// address the neighbours are strangers.
fn is_sweepable_lan(local_ip: Ipv4Addr) -> bool {
    local_ip.is_private() || local_ip.is_link_local()
}

/// Addresses a /24 sweep probes; none when the network must not be swept.
fn same_lan_probe_ips(local_ip: Ipv4Addr) -> Vec<Ipv4Addr> {
    if !is_sweepable_lan(local_ip) {
        return Vec::new();
    }
    let [a, b, c, own_host] = local_ip.octets();
    (1..=254)
        .filter(|host| *host != own_host)
        .map(|host| Ipv4Addr::new(a, b, c, host))
        .collect()
}

/// One probe of a /24 sweep: the UUID handshake. The answer is the id the
/// peer gave and the address it answered at; `None` when nothing answered.
async fn handshake(ip: Ipv4Addr, my_uuid: [u8; 16]) -> Option<(String, String)> {
    let ip = ip.to_string();
    probe_peer_id(&ip, &my_uuid)
        .await
        .ok()
        .map(|peer_id| (peer_id, ip))
}

/// The periodic scan: every 30 s, and at once when the local address changed.
pub(super) async fn run_lan_scan(
    handle: AppHandle,
    cancel: CancellationToken,
    registry: PeerRegistry,
    my_id: String,
    my_uuid: [u8; 16],
    rescan: Arc<Notify>,
) {
    let mut interval = time::interval(Duration::from_secs(30));

    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = interval.tick() => {}
            // The local address changed: scan the new network now.
            _ = rescan.notified() => {}
        }

        let Some(local_ip) = get_local_ipv4() else {
            continue;
        };

        let mut sweep = Sweep::new(same_lan_probe_ips(local_ip), SWEEP_WIDTH, |ip| {
            handshake(ip, my_uuid)
        });
        loop {
            let answer = tokio::select! {
                _ = cancel.cancelled() => return,
                answer = sweep.next() => answer,
            };
            let Some(answer) = answer else {
                break;
            };
            let Some((raw_peer_id, ip)) = answer else {
                continue;
            };
            let Some(peer_id) = normalize_uuid(&raw_peer_id) else {
                continue;
            };
            if peer_id == my_id {
                continue;
            }
            record_scan_hit(&handle, &registry, &my_uuid, &peer_id, &ip).await;
        }
    }
}

/// A UUID handshake answered at `ip`: record the route and, when that is
/// news, tell the frontend.
async fn record_scan_hit(
    handle: &AppHandle,
    registry: &PeerRegistry,
    my_uuid: &[u8; 16],
    peer_id: &str,
    ip: &str,
) {
    let (mut peer, changed) = registry.observe_handshake(peer_id, ip).await;

    // A UUID handshake carries no name. When mDNS hasn't named this
    // peer (multicast blocked, multi-homed hosts) or it was first
    // seen as an incoming connection, ask it once for its identity
    // so the user sees its real name and chat capabilities are known.
    let mut learned = false;
    if peer.known_caps().is_none()
        && let Ok(info) = probe::probe_peer_info(ip, my_uuid).await
        && info.id == peer_id
        && let Some(named) = registry.learn_identity(info).await
    {
        peer = named;
        learned = true;
    }

    if changed || learned {
        if changed {
            events::lan_log(
                handle,
                LogLevel::Info,
                &format!("LAN scan found {} at {}", short_id(peer_id), ip),
            );
        }
        registry.announce(&peer);
    }
}

/// The on-demand sweep: look for one peer whose known routes all failed.
/// Returns the address it answered at.
pub(super) async fn find_peer_on_lan(
    handle: &AppHandle,
    registry: &PeerRegistry,
    sweeps: &SweepMemory,
    my_uuid: [u8; 16],
    peer_id: &str,
) -> Option<String> {
    let target_id = normalize_uuid(peer_id).unwrap_or_else(|| peer_id.trim().to_string());
    let target_label: String = target_id.chars().take(8).collect();
    // A sweep that just failed for this peer will fail again; the periodic
    // scan and mDNS report the peer when it is back.
    if sweeps.recently_failed(&target_id, Instant::now()) {
        return None;
    }
    let local_ip = get_local_ipv4()?;
    // Empty on a public network, which is never swept.
    let candidates = same_lan_probe_ips(local_ip);
    if candidates.is_empty() {
        return None;
    }
    let [a, b, c, _] = local_ip.octets();

    events::lan_log(
        handle,
        LogLevel::Info,
        &format!(
            "Scanning {}.{}.{}.0/24 for {}",
            a,
            b,
            c,
            target_label.as_str()
        ),
    );

    let mut sweep = Sweep::new(candidates, SWEEP_WIDTH, |ip| handshake(ip, my_uuid));
    while let Some(answer) = sweep.next().await {
        let Some((found_id, ip)) = answer else {
            continue;
        };
        let found_id = normalize_uuid(&found_id).unwrap_or(found_id);
        if found_id == target_id {
            sweeps.clear(&target_id);
            registry.confirm_route(&target_id, &ip).await;
            events::lan_log(
                handle,
                LogLevel::Success,
                &format!("Recovered peer {} at {}", target_label.as_str(), ip),
            );
            return Some(ip);
        }
    }

    sweeps.record_failure(&target_id, Instant::now());
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const PEER: &str = "550e8400-e29b-41d4-a716-446655440000";

    #[test]
    fn a_failed_sweep_is_remembered_briefly_and_per_peer() {
        let memory = SweepMemory::default();
        let start = Instant::now();
        assert!(!memory.recently_failed(PEER, start));
        memory.record_failure(PEER, start);
        assert!(memory.recently_failed(PEER, start));
        assert!(memory.recently_failed(PEER, start + SWEEP_NEGATIVE_TTL - Duration::from_secs(1)));
        assert!(!memory.recently_failed(PEER, start + SWEEP_NEGATIVE_TTL));
        assert!(!memory.recently_failed("other-peer", start));

        // Found again: the next failure of its routes may sweep at once.
        memory.record_failure(PEER, start);
        memory.clear(PEER);
        assert!(!memory.recently_failed(PEER, start));

        // Bounded, and expired entries are dropped.
        for index in 0..SWEEP_MEMORY_LIMIT + 10 {
            memory.record_failure(
                &format!("peer-{index}"),
                start + Duration::from_millis(index as u64),
            );
        }
        assert_eq!(memory.lock().len(), SWEEP_MEMORY_LIMIT);
        assert!(!memory.recently_failed("peer-0", start + Duration::from_secs(1)));
        memory.record_failure(PEER, start + SWEEP_NEGATIVE_TTL * 2);
        assert_eq!(memory.lock().len(), 1);
    }

    #[test]
    fn only_private_and_link_local_networks_are_swept() {
        for public in [
            Ipv4Addr::new(8, 8, 8, 8),
            Ipv4Addr::new(203, 0, 113, 10),
            Ipv4Addr::new(172, 32, 0, 5),
            Ipv4Addr::new(100, 64, 0, 5),
        ] {
            assert!(same_lan_probe_ips(public).is_empty(), "{public}");
        }
        for private in [
            Ipv4Addr::new(192, 168, 1, 10),
            Ipv4Addr::new(10, 1, 2, 3),
            Ipv4Addr::new(172, 16, 0, 5),
            Ipv4Addr::new(169, 254, 7, 7),
        ] {
            assert_eq!(same_lan_probe_ips(private).len(), 253, "{private}");
        }
    }

    #[test]
    fn probe_range_covers_the_lan_without_self() {
        let local = Ipv4Addr::new(192, 168, 1, 10);
        let probes = same_lan_probe_ips(local);
        assert_eq!(probes.len(), 253);
        assert!(!probes.contains(&local));
        assert!(probes.contains(&Ipv4Addr::new(192, 168, 1, 1)));
        assert!(probes.contains(&Ipv4Addr::new(192, 168, 1, 254)));
        assert!(!probes.contains(&Ipv4Addr::new(192, 168, 1, 0)));
        assert!(!probes.contains(&Ipv4Addr::new(192, 168, 1, 255)));
    }
}
