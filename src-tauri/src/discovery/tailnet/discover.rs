//! The tailnet discovery loop: probe the addresses the platform inventory
//! lists and publish those that answer as LanDrop.

use std::collections::{HashMap, HashSet};
use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::Instant;
use tauri::AppHandle;
use tokio::sync::Mutex;
use tokio::task::JoinSet;
use tokio::time;
use tokio_util::sync::CancellationToken;

use crate::discovery::registry::DiscoveredPeer;
#[cfg(target_os = "windows")]
use crate::error::AppError;
use crate::events::{self, LogLevel, TailscaleState};
use crate::wire::probe;

/// Incremental DNS classification may add candidates rapidly. Pure additions
/// must not repeatedly cancel working probes; revocation always takes priority.
fn inventory_preserves_sweep(
    previous: &HashSet<Ipv4Addr>,
    next: &Result<HashSet<Ipv4Addr>, String>,
    same_generation: bool,
) -> bool {
    same_generation && next.as_ref().is_ok_and(|next| previous.is_subset(next))
}

pub(crate) async fn run_tailnet_discovery(
    handle: AppHandle,
    cancel: CancellationToken,
    my_uuid: [u8; 16],
    my_id: String,
    peers: Arc<Mutex<HashMap<String, DiscoveredPeer>>>,
    tailnet_ips: Arc<Mutex<HashSet<Ipv4Addr>>>,
    mut hints: tokio::sync::mpsc::Receiver<Ipv4Addr>,
) {
    let mut schedule = super::ProbeSchedule::default();
    let mut last_status = String::new();
    #[cfg(target_os = "windows")]
    let mut unknown_window = (Instant::now(), 4_usize);
    let inventory_cancel = cancel.child_token();
    let (inventory_tx, mut inventory_rx) =
        tokio::sync::watch::channel(Err("Checking installed Tailscale routes".to_string()));
    let inventory_worker =
        tokio::spawn(super::run_inventory(inventory_cancel.clone(), inventory_tx));
    'inventory: loop {
        let result = inventory_rx.borrow_and_update().clone();
        let (ips, state, message) = match result {
            Ok(ips) => (
                ips,
                TailscaleState::Available,
                "Tailscale connected; discovering running LanDrop devices".to_string(),
            ),
            Err(error) => (HashSet::new(), TailscaleState::Unavailable, error),
        };
        if message != last_status {
            events::tailscale_status(&handle, state, &message);
            events::lan_log(&handle, LogLevel::Info, &message);
            last_status = message;
        }
        *tailnet_ips.lock().await = ips.clone();
        {
            let mut peers = peers.lock().await;
            peers.retain(|id, peer| {
                if !peer.retain_tailnet_route(&ips) {
                    return true;
                }
                if peer.ip.is_empty() {
                    events::peer_lost(&handle, id);
                    false
                } else {
                    events::peer_discovered(&handle, peer);
                    true
                }
            });
        }
        let confirmed = peers
            .lock()
            .await
            .values()
            .filter_map(|peer| peer.tailscale_ip.as_ref()?.parse().ok())
            .collect();
        #[cfg(target_os = "windows")]
        let selected = {
            if unknown_window.0.elapsed() >= super::DISCOVERY_COOLDOWN {
                unknown_window = (Instant::now(), 4);
            }
            schedule.select_admitted(&ips, &confirmed, Instant::now(), |ip| {
                if !super::windows::classification_unknown(ip) {
                    return true;
                }
                if unknown_window.1 == 0 {
                    return false;
                }
                unknown_window.1 -= 1;
                true
            })
        };
        #[cfg(not(target_os = "windows"))]
        let selected = schedule.select(&ips, &confirmed, Instant::now());
        let sweep_empty = selected.is_empty();
        let mut candidates = selected.into_iter();
        #[cfg(target_os = "windows")]
        let sweep_generation = ips
            .iter()
            .find_map(|ip| super::windows::binding_for(*ip).map(|binding| binding.generation));
        let mut inventory_pending = false;
        let mut probes = JoinSet::new();
        loop {
            while probes.len() < super::PROBE_CONCURRENCY {
                let Some(ip) = candidates.next() else {
                    break;
                };
                #[cfg(target_os = "windows")]
                let binding = super::windows::binding_for(ip);
                probes.spawn(async move {
                    let result = probe::probe_peer_info(&ip.to_string(), &my_uuid).await;
                    #[cfg(target_os = "windows")]
                    let result = if binding.is_some() && binding == super::windows::binding_for(ip)
                    {
                        result
                    } else {
                        Err(AppError::connection(
                            "Tailscale route changed during discovery",
                        ))
                    };
                    #[cfg(target_os = "windows")]
                    let generation = binding.map(|binding| binding.generation);
                    #[cfg(not(target_os = "windows"))]
                    let generation = None::<u64>;
                    (ip, result, generation)
                });
            }
            let result = tokio::select! {
                biased;
                _ = cancel.cancelled() => break 'inventory,
                changed = inventory_rx.changed() => {
                    if changed.is_err() { break 'inventory; }
                    let next = inventory_rx.borrow_and_update().clone();
                    #[cfg(target_os = "windows")]
                    let same_generation = sweep_generation.is_some() && ips.iter().all(|ip| {
                        super::windows::binding_for(*ip).map(|binding| binding.generation)
                            == sweep_generation
                    });
                    #[cfg(not(target_os = "windows"))]
                    let same_generation = true;
                    if inventory_preserves_sweep(&ips, &next, same_generation) {
                        inventory_pending = true;
                        continue;
                    }
                    // Dropping JoinSet aborts every old-generation probe.
                    continue 'inventory;
                },
                result = probes.join_next() => result,
            };
            let Some(result) = result else {
                break;
            };
            let Ok((ip, result, _generation)) = result else {
                continue;
            };
            let result = result.ok().filter(|info| info.id != my_id);
            schedule.record(ip, result.is_some(), Instant::now());
            let Some(probe::PeerInfo {
                id,
                alias,
                device_type: dtype,
                caps,
            }) = result
            else {
                continue;
            };
            let ip = ip.to_string();
            let mut peers = peers.lock().await;
            #[cfg(target_os = "windows")]
            if ip
                .parse()
                .ok()
                .and_then(super::windows::binding_for)
                .map(|binding| binding.generation)
                != _generation
            {
                continue;
            }
            let peer = peers.entry(id.clone()).or_insert_with(|| {
                DiscoveredPeer::new(id, alias.clone(), dtype.clone(), ip.clone())
            });
            peer.alias = alias;
            peer.device_type = dtype;
            peer.set_caps(caps);
            peer.observe_route(&ip);
            let peer = peer.clone();
            drop(peers);
            // Keep confirmed tailnet devices for the next launch on phones.
            #[cfg(any(target_os = "android", target_os = "ios"))]
            if let Ok(ip) = ip.parse() {
                super::mobile::remember(ip);
            }
            events::peer_discovered(&handle, &peer);
        }
        if inventory_pending {
            continue;
        }
        let confirmed = peers
            .lock()
            .await
            .values()
            .filter_map(|peer| peer.tailscale_ip.as_ref()?.parse().ok())
            .collect();
        let delay = if sweep_empty {
            super::DISCOVERY_COOLDOWN
        } else {
            schedule.retry_delay(&ips, &confirmed, Instant::now())
        };
        // No periodic Windows OS inventory read. This timer only schedules
        // bounded app-presence retries, because starting LanDrop need not
        // change the already-connected friend's OS route.
        tokio::select! {
            biased;
            _ = cancel.cancelled() => break,
            changed = inventory_rx.changed() => {
                if changed.is_err() { break; }
            },
            Some(ip) = hints.recv() => {
                if ips.contains(&ip) && !confirmed.contains(&ip) {
                    schedule.request_probe(ip, Instant::now());
                }
            },
            _ = time::sleep(delay), if !ips.is_empty() => {}
        }
    }
    inventory_cancel.cancel();
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the worker was cancelled above; how it ended changes nothing here"
    )]
    let _ = inventory_worker.await;
    tailnet_ips.lock().await.clear();
    let empty = HashSet::new();
    peers.lock().await.retain(|id, peer| {
        if !peer.retain_tailnet_route(&empty) {
            return true;
        }
        if peer.ip.is_empty() {
            events::peer_lost(&handle, id);
            false
        } else {
            events::peer_discovered(&handle, peer);
            true
        }
    });
    events::tailscale_status(&handle, TailscaleState::Stopped, "Discovery stopped");
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;

    #[test]
    fn incremental_additions_preserve_sweep_but_revocation_never_does() {
        let first = Ipv4Addr::new(100, 64, 0, 1);
        let second = Ipv4Addr::new(100, 64, 0, 2);
        let before = std::collections::HashSet::from([first]);
        let added = Ok(std::collections::HashSet::from([first, second]));
        assert!(super::inventory_preserves_sweep(&before, &added, true));
        assert!(!super::inventory_preserves_sweep(&before, &added, false));
        assert!(!super::inventory_preserves_sweep(
            &before,
            &Ok(std::collections::HashSet::from([second])),
            true
        ));
        assert!(!super::inventory_preserves_sweep(
            &before,
            &Err("disconnected".into()),
            true
        ));
    }
}
