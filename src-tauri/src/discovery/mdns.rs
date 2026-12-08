//! mDNS: announce this device, browse for others, verify what resolves.

use mdns_sd::{ScopedIp, ServiceDaemon, ServiceEvent, ServiceInfo};
use std::collections::VecDeque;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;
use std::time::Duration;
use tauri::AppHandle;
use tokio::sync::Notify;
use tokio::task::JoinSet;
use tokio::time;
use tokio_util::sync::CancellationToken;

use super::netif::{get_local_ipv4, peer_address_score};
use super::registry::PeerRegistry;
use crate::error::AppError;
use crate::events::{self, LogLevel};
use crate::identity::{normalize_uuid, sanitize_alias, short_id};
use crate::wire::frame::{LOCAL_CAPS, MDNS_SERVICE_TYPE, TCP_PORT, parse_caps};
use crate::wire::probe::{PeerInfo, probe_peer_id};

/// How often the local LAN address is compared with the one mDNS announces.
const LOCAL_ADDRESS_POLL_INTERVAL: Duration = Duration::from_secs(5);
/// Verification probes for resolved mDNS records running at once. A probe
/// takes at most 700 ms, so a burst of 64 records is verified within 6 s.
const MDNS_VERIFY_CONCURRENCY: usize = 8;
/// Resolved records waiting for a probe; mDNS repeats whatever is dropped.
const MDNS_VERIFY_QUEUE: usize = 256;
/// Wait before mDNS is rebuilt after it failed or its browse ended, doubling
/// up to the maximum while it keeps failing.
const MDNS_RECOVERY_DELAY: Duration = Duration::from_secs(5);
const MDNS_RECOVERY_MAX_DELAY: Duration = Duration::from_secs(60);

fn service_instance_name(my_id: &str) -> String {
    format!("LanDrop-{}", short_id(my_id))
}

fn service_fullname(my_id: &str) -> String {
    format!("{}.{}", service_instance_name(my_id), MDNS_SERVICE_TYPE)
}

/// Build and register this device's mDNS service record.
fn register_landrop_service(
    handle: &AppHandle,
    mdns: &ServiceDaemon,
    my_id: &str,
    alias: &str,
    device_type: &str,
    local_ip: Ipv4Addr,
) {
    let caps = LOCAL_CAPS.join(",");
    let properties = [
        ("id", my_id),
        ("alias", alias),
        ("dtype", device_type),
        ("caps", caps.as_str()),
    ];
    let host_name = format!("landrop-{}.local.", short_id(my_id));
    let instance_name = service_instance_name(my_id);

    match ServiceInfo::new(
        MDNS_SERVICE_TYPE,
        &instance_name,
        &host_name,
        local_ip.to_string(),
        TCP_PORT,
        properties.as_slice(),
    ) {
        Ok(service) => match mdns.register(service) {
            Ok(_) => events::lan_log(
                handle,
                LogLevel::Success,
                &format!("Registered as \"{}\" on {}:{}", alias, local_ip, TCP_PORT),
            ),
            Err(e) => events::lan_log(
                handle,
                LogLevel::Error,
                &format!("Failed to register mDNS service: {}", e),
            ),
        },
        Err(e) => {
            events::lan_log(
                handle,
                LogLevel::Error,
                &format!("Failed to create mDNS service info: {}", e),
            );
        }
    }
}

fn choose_peer_ipv4<'a>(
    addresses: impl Iterator<Item = &'a ScopedIp>,
    local_ip: Ipv4Addr,
) -> Option<Ipv4Addr> {
    addresses
        .filter_map(|addr| match addr.to_ip_addr() {
            IpAddr::V4(v4) => Some((v4, peer_address_score(local_ip, v4))),
            _ => None,
        })
        .filter(|(_, score)| *score > 0)
        .max_by_key(|(_, score)| *score)
        .map(|(ip, _)| ip)
}

/// Name shown for a peer found through mDNS. TXT values come from the
/// network: sanitize them exactly like an identity-probe alias.
fn mdns_peer_alias(raw: &str, peer_id: &str) -> String {
    let alias = sanitize_alias(raw);
    if alias.is_empty() {
        format!("Device-{}", short_id(peer_id))
    } else {
        alias
    }
}

/// The address mDNS should announce, when it differs from the one in use.
/// No usable address at all is `UNSPECIFIED`: the registration is withdrawn
/// until the network is back.
fn local_address_change(current: Ipv4Addr, observed: Option<Ipv4Addr>) -> Option<Ipv4Addr> {
    let observed = observed.unwrap_or(Ipv4Addr::UNSPECIFIED);
    (observed != current).then_some(observed)
}

/// A resolved mDNS record that still has to pass its UUID probe.
#[derive(Clone, Debug, PartialEq, Eq)]
struct MdnsCandidate {
    id: String,
    alias: String,
    device_type: String,
    caps: Vec<String>,
    ip: String,
}

/// Resolved records waiting for a verification probe: one per peer (a newer
/// record replaces an older waiting one) and bounded.
#[derive(Default)]
struct VerifyQueue {
    waiting: VecDeque<MdnsCandidate>,
}

impl VerifyQueue {
    fn push(&mut self, candidate: MdnsCandidate) {
        if let Some(waiting) = self
            .waiting
            .iter_mut()
            .find(|waiting| waiting.id == candidate.id)
        {
            *waiting = candidate;
            return;
        }
        if self.waiting.len() == MDNS_VERIFY_QUEUE {
            self.waiting.pop_front();
        }
        self.waiting.push_back(candidate);
    }

    fn pop(&mut self) -> Option<MdnsCandidate> {
        self.waiting.pop_front()
    }
}

/// A running mDNS daemon with this device registered (when it has a LAN
/// address) and, normally, a browse for other devices.
struct MdnsSession {
    daemon: ServiceDaemon,
    browse: Option<mdns_sd::Receiver<ServiceEvent>>,
}

fn start_mdns(
    handle: &AppHandle,
    my_id: &str,
    alias: &str,
    device_type: &str,
    local_ip: Ipv4Addr,
) -> Result<MdnsSession, AppError> {
    let daemon = ServiceDaemon::new()
        .map_err(|e| AppError::platform(format!("Failed to create mDNS daemon: {e}")))?;
    if !local_ip.is_unspecified() {
        register_landrop_service(handle, &daemon, my_id, alias, device_type, local_ip);
    }
    match daemon.browse(MDNS_SERVICE_TYPE) {
        Ok(browse) => Ok(MdnsSession {
            daemon,
            browse: Some(browse),
        }),
        Err(e) => {
            crate::logging::debug_on_err(daemon.shutdown(), "shut down the mDNS daemon");
            Err(AppError::platform(format!("Failed to browse mDNS: {e}")))
        }
    }
}

/// Replace this device's record after its alias or address changed.
fn reregister_service(
    handle: &AppHandle,
    daemon: &ServiceDaemon,
    my_id: &str,
    alias: &str,
    device_type: &str,
    local_ip: Ipv4Addr,
    reason: &str,
) {
    if let Err(e) = daemon.unregister(&service_fullname(my_id)) {
        events::lan_log(
            handle,
            LogLevel::Warn,
            &format!("mDNS unregister before {reason} failed: {e}"),
        );
    }
    if !local_ip.is_unspecified() {
        register_landrop_service(handle, daemon, my_id, alias, device_type, local_ip);
    }
}

/// Next browse event; `None` when the browse channel has closed. Pends for
/// ever while there is no browse.
async fn next_browse_event(session: Option<&MdnsSession>) -> Option<ServiceEvent> {
    match session.and_then(|session| session.browse.as_ref()) {
        Some(browse) => browse.recv_async().await.ok(),
        None => std::future::pending().await,
    }
}

/// Turn a resolved record into a candidate for verification, or explain in
/// the log why it is ignored.
fn mdns_candidate(
    handle: &AppHandle,
    info: &mdns_sd::ResolvedService,
    my_id: &str,
    local_ip: Ipv4Addr,
) -> Option<MdnsCandidate> {
    // The current wire protocol uses one fixed service port; do not silently
    // route an incompatible record.
    if info.get_port() != TCP_PORT {
        return None;
    }
    // Extract peer info from TXT records
    let props = info.get_properties();
    let raw_peer_id = props.get_property_val_str("id").unwrap_or_default();
    let Some(peer_id) = normalize_uuid(raw_peer_id) else {
        if !raw_peer_id.is_empty() {
            events::lan_log(
                handle,
                LogLevel::Warn,
                &format!("Ignoring peer with invalid UUID: {raw_peer_id}"),
            );
        }
        return None;
    };
    // Skip our own service
    if peer_id == my_id {
        return None;
    }
    let alias = mdns_peer_alias(
        props.get_property_val_str("alias").unwrap_or_default(),
        &peer_id,
    );
    let device_type = props
        .get_property_val_str("dtype")
        .unwrap_or("desktop")
        .to_string();
    // 1.8.x records carry no `caps` key: known, empty.
    let caps = parse_caps(props.get_property_val_str("caps").unwrap_or_default());

    let Some(ip) = choose_peer_ipv4(info.get_addresses().iter(), local_ip) else {
        events::lan_log(
            handle,
            LogLevel::Warn,
            &format!(
                "Ignoring peer {} with no usable LAN IPv4 address",
                short_id(&peer_id)
            ),
        );
        return None;
    };
    let ip = ip.to_string();

    let advertised_ipv4s: Vec<String> = info
        .get_addresses()
        .iter()
        .filter_map(|addr| match addr.to_ip_addr() {
            IpAddr::V4(v4) => Some(v4.to_string()),
            _ => None,
        })
        .collect();
    if advertised_ipv4s.len() > 1 {
        events::lan_log(
            handle,
            LogLevel::Info,
            &format!(
                "Peer {} advertised IPs {}; using {}",
                short_id(&peer_id),
                advertised_ipv4s.join(", "),
                ip
            ),
        );
    }

    Some(MdnsCandidate {
        id: peer_id,
        alias,
        device_type,
        caps,
        ip,
    })
}

/// Expose a record whose UUID probe succeeded.
async fn publish_mdns_peer(registry: &PeerRegistry, candidate: MdnsCandidate) {
    let MdnsCandidate {
        id,
        alias,
        device_type,
        caps,
        ip,
    } = candidate;
    registry
        .upsert(
            PeerInfo {
                id,
                alias,
                device_type,
                caps,
            },
            &ip,
        )
        .await;
}

pub(super) struct MdnsContext {
    pub(super) handle: AppHandle,
    pub(super) cancel: CancellationToken,
    pub(super) registry: PeerRegistry,
    pub(super) my_id: String,
    pub(super) my_uuid: [u8; 16],
    pub(super) device_type: String,
    pub(super) alias_rx: tokio::sync::watch::Receiver<String>,
    /// Wakes the LAN scan when the local address changed.
    pub(super) rescan: Arc<Notify>,
}

/// mDNS: announce this device, browse for others, verify what resolves.
/// Returns the daemon still running at cancellation, for its goodbye.
///
/// mDNS `ServiceRemoved` is not acted on: it is unreliable (spurious on
/// adapter changes and cache expiry). The route monitor decides when a peer
/// is gone, for peers found by mDNS and by TCP scans alike.
pub(super) async fn run_mdns(
    context: MdnsContext,
    mut local_ip: Ipv4Addr,
) -> Option<ServiceDaemon> {
    let MdnsContext {
        handle,
        cancel,
        registry,
        my_id,
        my_uuid,
        device_type,
        mut alias_rx,
        rescan,
    } = context;
    let mut alias = alias_rx.borrow_and_update().clone();
    let mut alias_watch_alive = true;
    let mut session: Option<MdnsSession> = None;
    // The first start takes the same path as a recovery, and is due at once.
    let mut start_at = Some(time::Instant::now());
    let mut first_start = true;
    // Doubles with every failure; back to the minimum only after discovery
    // has run undisturbed for a while, so a browse that keeps ending cannot
    // restart (and log) every few seconds for ever.
    let mut recovery_delay = MDNS_RECOVERY_DELAY;
    let mut running_since: Option<time::Instant> = None;
    let mut address_poll = time::interval(LOCAL_ADDRESS_POLL_INTERVAL);
    address_poll.set_missed_tick_behavior(time::MissedTickBehavior::Delay);
    let mut candidates = VerifyQueue::default();
    let mut verifying: JoinSet<Option<MdnsCandidate>> = JoinSet::new();

    loop {
        // A multicast advertisement is only a candidate; verify its UUID
        // before exposing it as online. The probes run beside this loop, a
        // bounded number at a time: awaiting each one here (700 ms) let the
        // browse channel fill up, which ends the browse.
        while verifying.len() < MDNS_VERIFY_CONCURRENCY
            && let Some(candidate) = candidates.pop()
        {
            verifying.spawn(async move {
                let verified = probe_peer_id(&candidate.ip, &my_uuid)
                    .await
                    .is_ok_and(|found| found == candidate.id);
                verified.then_some(candidate)
            });
        }

        tokio::select! {
            _ = cancel.cancelled() => break,

            // ── Alias changed: re-register the service with the new TXT ──
            changed = alias_rx.changed(), if alias_watch_alive => {
                if changed.is_err() {
                    alias_watch_alive = false;
                    continue;
                }
                alias = alias_rx.borrow_and_update().clone();
                if let Some(active) = &session {
                    reregister_service(
                        &handle,
                        &active.daemon,
                        &my_id,
                        &alias,
                        &device_type,
                        local_ip,
                        "alias update",
                    );
                }
            }

            // ── Local address changed (Wi-Fi switch, network up after start) ──
            _ = address_poll.tick() => {
                let observed = tokio::task::spawn_blocking(get_local_ipv4)
                    .await
                    .ok()
                    .flatten();
                let Some(next) = local_address_change(local_ip, observed) else {
                    continue;
                };
                events::lan_log(
                    &handle,
                    LogLevel::Info,
                    &format!("Local IP changed: {local_ip} -> {next}"),
                );
                local_ip = next;
                if let Some(active) = session.as_mut() {
                    reregister_service(
                        &handle,
                        &active.daemon,
                        &my_id,
                        &alias,
                        &device_type,
                        local_ip,
                        "address update",
                    );
                    // Records resolved so far were judged against the old
                    // address. A new browse replays the daemon's cache, so
                    // they are judged again against the new one.
                    match active.daemon.browse(MDNS_SERVICE_TYPE) {
                        Ok(browse) => active.browse = Some(browse),
                        Err(e) => {
                            events::lan_log(
                                &handle,
                                LogLevel::Warn,
                                &format!("mDNS browse after address change failed: {e}"),
                            );
                            active.browse = None;
                            start_at = Some(time::Instant::now());
                        }
                    }
                }
                // The LAN scan should look at the new network now, not in
                // up to 30 s.
                rescan.notify_one();
            }

            Some(verified) = verifying.join_next(), if !verifying.is_empty() => {
                if let Ok(Some(candidate)) = verified {
                    publish_mdns_peer(&registry, candidate).await;
                }
            }

            // ── Start mDNS, or rebuild it after a failure ──
            () = time::sleep_until(start_at.unwrap_or_else(time::Instant::now)),
                if start_at.is_some() =>
            {
                // A daemon that is still running only needs a new browse.
                let started = match session.take() {
                    Some(existing) => match existing.daemon.browse(MDNS_SERVICE_TYPE) {
                        Ok(browse) => Ok(MdnsSession {
                            daemon: existing.daemon,
                            browse: Some(browse),
                        }),
                        Err(_) => {
                            crate::logging::debug_on_err(
                                existing.daemon.shutdown(),
                                "shut down the mDNS daemon",
                            );
                            start_mdns(&handle, &my_id, &alias, &device_type, local_ip)
                        }
                    },
                    None => start_mdns(&handle, &my_id, &alias, &device_type, local_ip),
                };
                match started {
                    Ok(started) => {
                        let text = if first_start {
                            "mDNS daemon started; browsing for LanDrop devices on network..."
                        } else {
                            "mDNS discovery restarted"
                        };
                        events::lan_log(&handle, LogLevel::Success, text);
                        session = Some(started);
                        start_at = None;
                        running_since = Some(time::Instant::now());
                    }
                    Err(error) => {
                        events::lan_log(
                            &handle,
                            LogLevel::Error,
                            &format!("{error}; retrying in {} s", recovery_delay.as_secs()),
                        );
                        // Linux-specific diagnostics: common causes are firewall blocking
                        // UDP 5353 or NetworkManager not enabling mDNS per connection.
                        #[cfg(target_os = "linux")]
                        {
                            if first_start {
                                events::lan_log(
                                    &handle,
                                    LogLevel::Warn,
                                    "Linux mDNS troubleshooting: ensure UDP port 5353 is allowed \
                                     by your firewall (ufw/firewalld), and that NetworkManager \
                                     has connection.mdns=2 (or install avahi-daemon).",
                                );
                            }
                        }
                        start_at = Some(time::Instant::now() + recovery_delay);
                        recovery_delay = (recovery_delay * 2).min(MDNS_RECOVERY_MAX_DELAY);
                    }
                }
                first_start = false;
            }

            // ── mDNS browse events, natively async (no blocking-pool churn) ──
            event = next_browse_event(session.as_ref()) => {
                match event {
                    Some(ServiceEvent::ServiceResolved(info)) => {
                        if let Some(candidate) = mdns_candidate(&handle, &info, &my_id, local_ip) {
                            candidates.push(candidate);
                        }
                    }
                    Some(_) => {}
                    // The daemon ends a browse whose channel filled up, and
                    // every browse when it stops. Without one no peer is ever
                    // resolved again, so this is a failure to recover from,
                    // not a reason to leave the loop (which would also stop
                    // alias and address updates).
                    None => {
                        if running_since
                            .take()
                            .is_some_and(|since| since.elapsed() >= MDNS_RECOVERY_MAX_DELAY)
                        {
                            recovery_delay = MDNS_RECOVERY_DELAY;
                        }
                        events::lan_log(
                            &handle,
                            LogLevel::Error,
                            &format!(
                                "mDNS browse stopped unexpectedly; restarting in {} s",
                                recovery_delay.as_secs()
                            ),
                        );
                        if let Some(active) = session.as_mut() {
                            active.browse = None;
                        }
                        start_at = Some(time::Instant::now() + recovery_delay);
                        recovery_delay = (recovery_delay * 2).min(MDNS_RECOVERY_MAX_DELAY);
                    }
                }
            }
        }
    }
    session.map(|session| session.daemon)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scoped(a: u8, b: u8, c: u8, d: u8) -> ScopedIp {
        ScopedIp::from(IpAddr::V4(Ipv4Addr::new(a, b, c, d)))
    }

    #[test]
    fn mdns_alias_is_sanitized_like_a_probe_alias() {
        let id = "550e8400-e29b-41d4-a716-446655440000";
        assert_eq!(mdns_peer_alias("  Studio\tPC\u{7}\n", id), "StudioPC");
        assert_eq!(
            mdns_peer_alias(&"x".repeat(200), id).len(),
            crate::identity::MAX_ALIAS_BYTES
        );
        // Nothing printable left: fall back to the id-based name.
        assert_eq!(mdns_peer_alias(" \u{0} ", id), "Device-550e8400");
        assert_eq!(mdns_peer_alias("", id), "Device-550e8400");
    }

    #[test]
    fn local_address_changes_are_detected_including_loss_of_the_network() {
        let home = Ipv4Addr::new(192, 168, 1, 10);
        let office = Ipv4Addr::new(10, 0, 0, 7);
        assert_eq!(local_address_change(home, Some(home)), None);
        assert_eq!(local_address_change(home, Some(office)), Some(office));
        // Started before the network was up.
        assert_eq!(
            local_address_change(Ipv4Addr::UNSPECIFIED, Some(home)),
            Some(home)
        );
        assert_eq!(local_address_change(Ipv4Addr::UNSPECIFIED, None), None);
        // Network gone: withdraw the stale registration.
        assert_eq!(
            local_address_change(home, None),
            Some(Ipv4Addr::UNSPECIFIED)
        );
    }

    #[test]
    fn mdns_verification_queue_is_bounded_and_keeps_one_record_per_peer() {
        let candidate = |id: usize, ip: &str| MdnsCandidate {
            id: format!("peer-{id}"),
            alias: "A".into(),
            device_type: "desktop".into(),
            caps: Vec::new(),
            ip: ip.into(),
        };
        let mut queue = VerifyQueue::default();
        queue.push(candidate(1, "192.168.1.5"));
        queue.push(candidate(2, "192.168.1.6"));
        // A newer record for a waiting peer replaces it in place.
        queue.push(candidate(1, "192.168.1.50"));
        assert_eq!(queue.pop(), Some(candidate(1, "192.168.1.50")));
        assert_eq!(queue.pop(), Some(candidate(2, "192.168.1.6")));
        assert_eq!(queue.pop(), None);

        for id in 0..MDNS_VERIFY_QUEUE + 5 {
            queue.push(candidate(id, "192.168.1.5"));
        }
        // The oldest waiting records were dropped; mDNS repeats them.
        assert_eq!(queue.pop(), Some(candidate(5, "192.168.1.5")));
        let mut remaining = 1;
        while queue.pop().is_some() {
            remaining += 1;
        }
        assert_eq!(remaining, MDNS_VERIFY_QUEUE);
    }

    #[test]
    fn chooses_the_same_lan_address_from_multiple_advertisements() {
        let local = Ipv4Addr::new(192, 168, 1, 10);
        let advertised = [
            scoped(10, 8, 0, 6),     // VPN
            scoped(192, 168, 1, 44), // real LAN
            scoped(172, 17, 0, 2),   // docker bridge
        ];
        assert_eq!(
            choose_peer_ipv4(advertised.iter(), local),
            Some(Ipv4Addr::new(192, 168, 1, 44))
        );

        // Nothing on this LAN: no candidate at all.
        let off_lan = [scoped(10, 8, 0, 6)];
        assert_eq!(choose_peer_ipv4(off_lan.iter(), local), None);
    }

    #[test]
    fn derives_stable_service_names_from_the_device_id() {
        let id = "550e8400-e29b-41d4-a716-446655440000";
        assert_eq!(service_instance_name(id), "LanDrop-550e8400");
        assert_eq!(
            service_fullname(id),
            "LanDrop-550e8400._landrop._tcp.local."
        );
    }
}
