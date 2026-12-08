//! Admission control for inbound sessions: a probe pool and a transfer pool,
//! each capped in total and per address.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Arc;
use tokio::sync::Notify;

/// Inbound sessions that carry a unit (text, chat event, file batch).
const MAX_TRANSFER_SESSIONS: usize = 32;
/// One address may hold a quarter of the transfer slots, so starving everyone
/// else takes at least four cooperating hosts. Each send is one session, and
/// eight at once is far more than one device produces.
const MAX_TRANSFER_SESSIONS_PER_IP: usize = 8;
/// Connections that have not sent their first frame yet: discovery probes and
/// sessions about to become transfers. They have their own pool, so transfers
/// can never starve probes, and each is short-lived (handshake timeout plus
/// one control-frame timeout).
const MAX_PENDING_SESSIONS: usize = 64;
/// A peer probes this device with one or two connections at a time (route
/// monitor, LAN scan, mDNS verification).
const MAX_PENDING_SESSIONS_PER_IP: usize = 8;

/// Which pool an inbound session counts against.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum SessionStage {
    /// Before the first frame: a probe, or a transfer about to start.
    Pending,
    /// A unit is being received.
    Transfer,
}

#[derive(Default)]
struct StageCounts {
    total: usize,
    by_ip: HashMap<IpAddr, usize>,
}

impl StageCounts {
    fn admit(&mut self, ip: IpAddr, max_total: usize, max_per_ip: usize) -> bool {
        if self.total >= max_total || self.by_ip.get(&ip).is_some_and(|held| *held >= max_per_ip) {
            return false;
        }
        self.total += 1;
        *self.by_ip.entry(ip).or_insert(0) += 1;
        true
    }

    fn release(&mut self, ip: IpAddr) {
        self.total = self.total.saturating_sub(1);
        if let Some(count) = self.by_ip.get_mut(&ip) {
            *count -= 1;
            if *count == 0 {
                self.by_ip.remove(&ip);
            }
        }
    }
}

#[derive(Default)]
struct LimiterState {
    pending: StageCounts,
    transfer: StageCounts,
    tasks: usize,
}

/// Admission control for inbound sessions. One instance serves every discovery
/// run of the process, so a refresh cannot reset the counts while sessions of
/// the previous run are still receiving.
#[derive(Default)]
pub(crate) struct SessionLimiter {
    state: std::sync::Mutex<LimiterState>,
    idle: Notify,
}

impl SessionLimiter {
    fn lock(&self) -> std::sync::MutexGuard<'_, LimiterState> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Take a slot for `ip` in `stage`; `None` when the stage or the address
    /// is at its limit.
    pub(super) fn try_admit(
        self: &Arc<Self>,
        stage: SessionStage,
        ip: IpAddr,
    ) -> Option<SessionPermit> {
        let mut state = self.lock();
        let admitted = match stage {
            SessionStage::Pending => {
                state
                    .pending
                    .admit(ip, MAX_PENDING_SESSIONS, MAX_PENDING_SESSIONS_PER_IP)
            }
            SessionStage::Transfer => {
                state
                    .transfer
                    .admit(ip, MAX_TRANSFER_SESSIONS, MAX_TRANSFER_SESSIONS_PER_IP)
            }
        };
        admitted.then(|| SessionPermit {
            limiter: self.clone(),
            stage,
            ip,
        })
    }

    /// Count a running session task until the returned guard drops.
    pub(super) fn track_task(self: &Arc<Self>) -> SessionTask {
        self.lock().tasks += 1;
        SessionTask {
            limiter: self.clone(),
        }
    }

    /// Resolves once no session task is running any more.
    #[cfg(desktop)]
    pub(crate) async fn wait_idle(&self) {
        loop {
            let idle = self.idle.notified();
            if self.lock().tasks == 0 {
                return;
            }
            idle.await;
        }
    }
}

/// One slot in a session pool, returned when dropped.
pub(super) struct SessionPermit {
    limiter: Arc<SessionLimiter>,
    stage: SessionStage,
    ip: IpAddr,
}

impl Drop for SessionPermit {
    fn drop(&mut self) {
        let mut state = self.limiter.lock();
        match self.stage {
            SessionStage::Pending => state.pending.release(self.ip),
            SessionStage::Transfer => state.transfer.release(self.ip),
        }
    }
}

/// Marks a session task as running; `wait_idle` waits for all of them.
pub(super) struct SessionTask {
    limiter: Arc<SessionLimiter>,
}

impl Drop for SessionTask {
    fn drop(&mut self) {
        let mut state = self.limiter.lock();
        state.tasks = state.tasks.saturating_sub(1);
        if state.tasks == 0 {
            self.limiter.idle.notify_waiters();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    fn host(last: u8) -> IpAddr {
        IpAddr::V4(Ipv4Addr::new(192, 168, 1, last))
    }

    // ── Inbound session admission ──

    #[test]
    fn one_address_cannot_take_every_transfer_slot() {
        let limiter = Arc::new(SessionLimiter::default());
        let greedy: Vec<_> = (0..MAX_TRANSFER_SESSIONS_PER_IP)
            .map(|_| {
                limiter
                    .try_admit(SessionStage::Transfer, host(66))
                    .expect("within the cap")
            })
            .collect();
        assert!(
            limiter
                .try_admit(SessionStage::Transfer, host(66))
                .is_none(),
            "the per-address cap applies"
        );
        assert!(
            limiter.try_admit(SessionStage::Transfer, host(7)).is_some(),
            "other peers are still served"
        );
        drop(greedy);
        assert!(
            limiter
                .try_admit(SessionStage::Transfer, host(66))
                .is_some()
        );
    }

    #[test]
    fn transfers_cannot_starve_probes() {
        let limiter = Arc::new(SessionLimiter::default());
        // Every transfer slot is taken, by as many hosts as that needs.
        let mut transfers = Vec::new();
        let mut last = 10;
        while transfers.len() < MAX_TRANSFER_SESSIONS {
            match limiter.try_admit(SessionStage::Transfer, host(last)) {
                Some(permit) => transfers.push(permit),
                None => last += 1,
            }
        }
        assert!(
            limiter
                .try_admit(SessionStage::Transfer, host(200))
                .is_none()
        );
        // A probe from anyone is still admitted, including from those hosts.
        assert!(
            limiter
                .try_admit(SessionStage::Pending, host(200))
                .is_some()
        );
        assert!(limiter.try_admit(SessionStage::Pending, host(10)).is_some());

        // Connections that never send a frame are capped per address and in
        // total, and do not consume transfer slots.
        drop(transfers);
        let idle: Vec<_> = (0..MAX_PENDING_SESSIONS_PER_IP)
            .map(|_| {
                limiter
                    .try_admit(SessionStage::Pending, host(66))
                    .expect("within the cap")
            })
            .collect();
        assert!(limiter.try_admit(SessionStage::Pending, host(66)).is_none());
        assert!(
            limiter
                .try_admit(SessionStage::Transfer, host(66))
                .is_some()
        );
        let mut pending = idle;
        let mut last = 100;
        while pending.len() < MAX_PENDING_SESSIONS {
            match limiter.try_admit(SessionStage::Pending, host(last)) {
                Some(permit) => pending.push(permit),
                None => last += 1,
            }
        }
        assert!(
            limiter
                .try_admit(SessionStage::Pending, host(250))
                .is_none()
        );
    }

    #[cfg(desktop)]
    #[tokio::test(flavor = "current_thread")]
    async fn quit_waits_for_running_sessions_and_no_longer() {
        let limiter = Arc::new(SessionLimiter::default());
        // Nothing running: no wait at all.
        limiter.wait_idle().await;

        let first = limiter.track_task();
        let second = limiter.track_task();
        let wait = limiter.wait_idle();
        tokio::pin!(wait);
        let short = std::time::Duration::from_millis(20);
        assert!(tokio::time::timeout(short, &mut wait).await.is_err());
        drop(first);
        assert!(tokio::time::timeout(short, &mut wait).await.is_err());
        drop(second);
        assert!(tokio::time::timeout(short, &mut wait).await.is_ok());
    }
}
