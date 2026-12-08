//! Keeps checking every known route and drops the ones that stopped
//! answering.

use std::time::{Duration, Instant};
use tokio::time;
use tokio_util::sync::CancellationToken;

use super::registry::PeerRegistry;
use super::sweep::{SWEEP_WIDTH, Sweep};
use super::tailnet;
use crate::wire::probe::{self, probe_peer_id};

/// TCP-scan-only peers also expire, even if no mDNS goodbye ever arrives.
pub(super) async fn monitor_routes(
    cancel: CancellationToken,
    my_uuid: [u8; 16],
    registry: PeerRegistry,
) {
    let mut interval = time::interval(Duration::from_secs(15));
    interval.set_missed_tick_behavior(time::MissedTickBehavior::Delay);
    loop {
        tokio::select! { _ = cancel.cancelled() => return, _ = interval.tick() => {} }
        let checked_at = Instant::now();
        let routes = registry.monitored_routes().await;
        let mut sweep = Sweep::new(
            routes,
            SWEEP_WIDTH,
            |(id, ip): (String, String)| async move {
                let alive = if ip.parse().is_ok_and(tailnet::is_tailscale_ipv4) {
                    probe::probe_peer_info(&ip, &my_uuid)
                        .await
                        .is_ok_and(|info| info.id == id)
                } else {
                    probe_peer_id(&ip, &my_uuid)
                        .await
                        .is_ok_and(|found| found == id)
                };
                (id, ip, alive)
            },
        );
        loop {
            let checked = tokio::select! { _ = cancel.cancelled() => return, checked = sweep.next() => checked };
            let Some((id, ip, alive)) = checked else {
                break;
            };
            if alive {
                continue;
            }
            registry.forget_route(&id, &ip, checked_at).await;
        }
    }
}
