use mdns_sd::{ScopedIp, ServiceDaemon, ServiceEvent, ServiceInfo};
use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::net::{IpAddr, Ipv4Addr, SocketAddrV4};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
#[cfg(target_os = "android")]
use tauri::Manager;
use tauri::{AppHandle, Emitter};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, Notify};
use tokio::task::JoinSet;
use tokio::time;
use tokio_util::sync::CancellationToken;

use super::identity::{DeviceIdentity, normalize_uuid, sanitize_alias};
use super::protocol::{ChatEvent, Message};
use super::protocol::{LOCAL_CAPS, MDNS_SERVICE_TYPE, TCP_PORT, local_caps, parse_caps};
use super::tailscale;
use super::transfer::{
    Connection, ProgressSink, ReceiveProgress, ReceivedFiles, ack_committed_unit, expect_unit_end,
    nack_reason, probe_peer_id, send_ack,
};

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

/// Peers known only from inbound sessions. Every such session may claim a
/// fresh random UUID, so their number is capped and the oldest is dropped.
const MAX_INBOUND_ONLY_PEERS: usize = 64;

/// Binding the listener: a previous instance (update restart) may hold the
/// port for a few seconds.
pub const BIND_ATTEMPTS: u32 = 5;
pub const BIND_RETRY_DELAY: Duration = Duration::from_millis(800);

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

/// Which pool an inbound session counts against.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SessionStage {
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
pub struct SessionLimiter {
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
    fn try_admit(self: &Arc<Self>, stage: SessionStage, ip: IpAddr) -> Option<SessionPermit> {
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
    fn track_task(self: &Arc<Self>) -> SessionTask {
        self.lock().tasks += 1;
        SessionTask {
            limiter: self.clone(),
        }
    }

    /// Resolves once no session task is running any more.
    #[cfg(desktop)]
    pub async fn wait_idle(&self) {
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
struct SessionPermit {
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
struct SessionTask {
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

/// Bind the transfer listener, retrying while an earlier instance releases
/// the port. The error is returned to whoever started the service: a device
/// that cannot listen must not look healthy.
pub async fn bind_listener(
    address: SocketAddrV4,
    attempts: u32,
    retry_delay: Duration,
    mut log: impl FnMut(&str, &str),
) -> Result<TcpListener, String> {
    let mut attempt = 1;
    loop {
        match TcpListener::bind(address).await {
            Ok(listener) => {
                log(
                    "success",
                    &format!("TCP listener on port {}", address.port()),
                );
                return Ok(listener);
            }
            Err(error) if attempt < attempts => {
                log(
                    "warn",
                    &format!("TCP bind retry {attempt}/{attempts}: {error}"),
                );
                attempt += 1;
                time::sleep(retry_delay).await;
            }
            Err(error) => {
                let message = format!(
                    "Cannot listen on TCP port {} after {attempts} attempts: {error}",
                    address.port()
                );
                log("error", &message);
                return Err(message);
            }
        }
    }
}

fn service_instance_name(my_id: &str) -> String {
    format!("LanDrop-{}", &my_id[..8])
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
    let host_name = format!("landrop-{}.local.", &my_id[..8]);
    let instance_name = service_instance_name(my_id);

    match ServiceInfo::new(
        MDNS_SERVICE_TYPE,
        &instance_name,
        &host_name,
        local_ip.to_string(),
        TCP_PORT,
        &properties[..],
    ) {
        Ok(service) => match mdns.register(service) {
            Ok(_) => emit_log(
                handle,
                "success",
                &format!("Registered as \"{}\" on {}:{}", alias, local_ip, TCP_PORT),
            ),
            Err(e) => emit_log(
                handle,
                "error",
                &format!("Failed to register mDNS service: {}", e),
            ),
        },
        Err(e) => {
            emit_log(
                handle,
                "error",
                &format!("Failed to create mDNS service info: {}", e),
            );
        }
    }
}

/// Emit a log event to the frontend debug panel
pub(super) fn emit_log(handle: &AppHandle, level: &str, text: &str) {
    let _ = handle.emit(
        "lan_log",
        serde_json::json!({
            "level": level,
            "text": text,
        }),
    );
    eprintln!("[LAN {}] {}", level, text);
}

#[cfg(target_os = "android")]
fn emit_android_receive_notification(handle: &AppHandle, title: &str, body: &str) {
    use tauri_plugin_notification::NotificationExt;

    let focused = handle
        .get_webview_window("main")
        .and_then(|window| window.is_focused().ok())
        .is_some_and(|focused| focused);
    if focused {
        return;
    }

    let _ = handle
        .notification()
        .builder()
        .channel_id("landrop-incoming-v2")
        .title(title)
        .body(body)
        .group("landrop")
        .auto_cancel()
        .show();
}

#[cfg(not(target_os = "android"))]
fn emit_android_receive_notification(_handle: &AppHandle, _title: &str, _body: &str) {}

fn notification_text_preview(text: &str) -> String {
    const MAX_CHARS: usize = 160;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "New message received".to_string();
    }

    let mut preview: String = trimmed.chars().take(MAX_CHARS).collect();
    if trimmed.chars().count() > MAX_CHARS {
        preview.push_str("...");
    }
    preview
}

const BAD_INTERFACE_KEYWORDS: &[&str] = &[
    "tailscale",
    "tun",
    "tap",
    "wg",
    "vpn",
    "proton",
    "nord",
    "mullvad",
    "wireguard",
    "virtual",
    "hyper-v",
    "vethernet",
    "vmware",
    "virtualbox",
    "wsl",
    "docker",
    "bluetooth",
    "loopback",
];

fn is_bad_interface(name: &str) -> bool {
    let name_lower = name.to_lowercase();
    BAD_INTERFACE_KEYWORDS
        .iter()
        .any(|keyword| name_lower.contains(keyword))
}

fn is_usable_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    !(tailscale::is_tailscale_ipv4(ip)
        || ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || octets[0] == 169 && octets[1] == 254)
}

fn private_ipv4_score(ip: Ipv4Addr) -> i32 {
    let octets = ip.octets();
    if octets[0] == 192 && octets[1] == 168 {
        30
    } else if octets[0] == 172 && (16..=31).contains(&octets[1]) {
        20
    } else if octets[0] == 10 {
        10
    } else {
        1
    }
}

fn is_same_lan_ipv4(local_ip: Ipv4Addr, peer_ip: Ipv4Addr) -> bool {
    let local = local_ip.octets();
    let peer = peer_ip.octets();
    local[0] == peer[0] && local[1] == peer[1] && local[2] == peer[2]
}

fn local_interface_score(name: &str, ip: Ipv4Addr) -> i32 {
    if !is_usable_ipv4(ip) {
        return -1000;
    }

    let mut score = private_ipv4_score(ip);
    if is_bad_interface(name) {
        score -= 100;
    }
    score
}

fn peer_address_score(local_ip: Ipv4Addr, peer_ip: Ipv4Addr) -> i32 {
    if !is_usable_ipv4(peer_ip) || !is_same_lan_ipv4(local_ip, peer_ip) {
        return -1000;
    }

    let mut score = private_ipv4_score(peer_ip);
    score += 100;

    score
}

/// Get the local LAN IPv4 address, preferring physical private LAN adapters over VPN/VM adapters.
pub fn get_local_ipv4() -> Option<Ipv4Addr> {
    let interfaces = local_ip_address::list_afinet_netifas().unwrap_or_default();

    interfaces
        .iter()
        .filter_map(|(name, ip)| match ip {
            IpAddr::V4(v4) => Some((*v4, local_interface_score(name, *v4))),
            _ => None,
        })
        .filter(|(_, score)| *score > 0)
        .max_by_key(|(_, score)| *score)
        .map(|(ip, _)| ip)
        .or_else(|| {
            interfaces.iter().find_map(|(name, ip)| {
                if is_bad_interface(name) {
                    return None;
                }
                match ip {
                    IpAddr::V4(v4) if is_usable_ipv4(*v4) => Some(*v4),
                    _ => None,
                }
            })
        })
        .or_else(|| {
            interfaces.iter().find_map(|(_, ip)| match ip {
                IpAddr::V4(v4) if is_usable_ipv4(*v4) => Some(*v4),
                _ => None,
            })
        })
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

pub fn is_current_lan_peer_ip(peer_ip: &str) -> bool {
    match (get_local_ipv4(), peer_ip.parse::<Ipv4Addr>()) {
        (Some(local_ip), Ok(peer_ip)) => is_same_lan_ipv4(local_ip, peer_ip),
        _ => false,
    }
}

/// A /24 sweep sends this device's UUID to every address that answers. That
/// is acceptable on a private (RFC 1918) or link-local network; on a public
/// address the neighbours are strangers.
fn is_sweepable_lan(local_ip: Ipv4Addr) -> bool {
    local_ip.is_private() || local_ip.is_link_local()
}

/// Addresses a /24 sweep probes; none when the network must not be swept.
pub(super) fn same_lan_probe_ips(local_ip: Ipv4Addr) -> Vec<Ipv4Addr> {
    if !is_sweepable_lan(local_ip) {
        return Vec::new();
    }
    let [a, b, c, own_host] = local_ip.octets();
    (1..=254)
        .filter(|host| *host != own_host)
        .map(|host| Ipv4Addr::new(a, b, c, host))
        .collect()
}

#[derive(Clone, Debug, Serialize)]
pub struct DiscoveredPeer {
    pub id: String,
    pub alias: String,
    pub device_type: String,
    pub ip: String,
    pub port: u16,
    pub network: String,
    pub lan_ip: Option<String>,
    pub tailscale_ip: Option<String>,
    /// Protocol capabilities (`ack`, `chat2`). Empty for 1.8.x peers and for
    /// peers whose capabilities are not known yet (see `caps_known`).
    pub caps: Vec<String>,
    /// False for peers found only by a UUID handshake (healer scan, inbound
    /// session); an identity probe fills `caps` on first need.
    #[serde(skip)]
    caps_known: bool,
    #[serde(skip)]
    lan_seen: Option<Instant>,
    #[serde(skip)]
    tailscale_seen: Option<Instant>,
    /// LAN address seen only as the source of an inbound session that claimed
    /// this id. Nothing verified it, so it is tried after every discovery
    /// route and never replaces one.
    #[serde(skip)]
    inbound_ip: Option<String>,
    /// Last inbound session from this peer.
    #[serde(skip)]
    inbound_seen: Option<Instant>,
    /// True until a discovery path (verified mDNS record, LAN scan, tailnet
    /// probe, or a successful outgoing connection) has confirmed this peer.
    #[serde(skip)]
    inbound_only: bool,
}

impl DiscoveredPeer {
    pub fn new(id: String, alias: String, device_type: String, ip: String) -> Self {
        let mut peer = Self {
            id,
            alias,
            device_type,
            ip: String::new(),
            port: TCP_PORT,
            network: String::new(),
            lan_ip: None,
            tailscale_ip: None,
            caps: Vec::new(),
            caps_known: false,
            lan_seen: None,
            tailscale_seen: None,
            inbound_ip: None,
            inbound_seen: None,
            inbound_only: false,
        };
        peer.observe_route(&ip);
        peer
    }

    /// A peer first seen as the sender of an inbound session.
    fn from_inbound(id: String, ip: &str) -> Self {
        let alias = format!("Device-{}", id.get(..8).unwrap_or(&id));
        let mut peer = Self {
            id,
            alias,
            device_type: "desktop".into(),
            ip: String::new(),
            port: TCP_PORT,
            network: String::new(),
            lan_ip: None,
            tailscale_ip: None,
            caps: Vec::new(),
            caps_known: false,
            lan_seen: None,
            tailscale_seen: None,
            inbound_ip: None,
            inbound_seen: None,
            inbound_only: true,
        };
        peer.observe_inbound(ip);
        peer
    }

    /// Capabilities learned from mDNS TXT or an identity response.
    pub fn set_caps(&mut self, caps: Vec<String>) {
        self.caps = caps;
        self.caps_known = true;
    }

    /// `None` until capabilities have been learned from TXT or identity.
    pub fn known_caps(&self) -> Option<&[String]> {
        self.caps_known.then_some(self.caps.as_slice())
    }

    /// A route learned from discovery: a verified mDNS record, a LAN scan or
    /// tailnet probe, or a successful outgoing connection.
    pub fn observe_route(&mut self, ip: &str) {
        if ip.parse().is_ok_and(tailscale::is_tailscale_ipv4) {
            self.tailscale_ip = Some(ip.to_string());
            self.tailscale_seen = Some(Instant::now());
        } else {
            self.lan_ip = Some(ip.to_string());
            self.lan_seen = Some(Instant::now());
            if self.inbound_ip.as_deref() == Some(ip) {
                self.inbound_ip = None;
            }
        }
        self.inbound_only = false;
        self.select_preferred_route();
    }

    /// The source address of an inbound session that claimed this peer's id.
    /// The claim is not authenticated, so a LAN address is only remembered as
    /// a fallback: it never displaces or outranks a discovery route. Tailnet
    /// sources are recorded as before; their admission already tied the
    /// address to the tailnet.
    pub fn observe_inbound(&mut self, ip: &str) {
        self.inbound_seen = Some(Instant::now());
        if ip.parse().is_ok_and(tailscale::is_tailscale_ipv4) {
            self.tailscale_ip = Some(ip.to_string());
            self.tailscale_seen = Some(Instant::now());
        } else if self.lan_ip.as_deref() != Some(ip) {
            self.inbound_ip = Some(ip.to_string());
        }
        self.select_preferred_route();
    }

    /// The unverified fallback route, if any.
    pub fn inbound_route(&self) -> Option<&str> {
        self.inbound_ip.as_deref()
    }

    fn select_preferred_route(&mut self) {
        if let Some(ip) = &self.lan_ip {
            self.ip = ip.clone();
            self.network = "lan".into();
        } else if let Some(ip) = &self.tailscale_ip {
            self.ip = ip.clone();
            self.network = "tailscale".into();
        } else if let Some(ip) = &self.inbound_ip {
            self.ip = ip.clone();
            self.network = "lan".into();
        } else {
            self.ip.clear();
        }
    }

    /// Routes learned from discovery, best first.
    pub fn route_ips(&self) -> Vec<String> {
        self.lan_ip
            .iter()
            .chain(self.tailscale_ip.iter())
            .cloned()
            .collect()
    }

    /// Every address the route monitor should keep checking.
    fn monitored_ips(&self) -> Vec<String> {
        let mut ips = self.route_ips();
        ips.extend(self.inbound_ip.iter().cloned());
        ips
    }

    pub fn forget_route_before(&mut self, ip: &str, checked_at: Instant) {
        if self.inbound_ip.as_deref() == Some(ip)
            && self.inbound_seen.is_none_or(|seen| seen <= checked_at)
        {
            self.inbound_ip = None;
        }
        if self.lan_ip.as_deref() == Some(ip) && self.lan_seen.is_none_or(|seen| seen <= checked_at)
        {
            self.lan_ip = None;
            self.lan_seen = None;
        }
        if self.tailscale_ip.as_deref() == Some(ip)
            && self.tailscale_seen.is_none_or(|seen| seen <= checked_at)
        {
            self.tailscale_ip = None;
            self.tailscale_seen = None;
        }
        self.select_preferred_route();
    }

    /// Inventory revocation is authoritative, independent of last probe time.
    fn retain_tailnet_route(&mut self, eligible: &HashSet<Ipv4Addr>) -> bool {
        if self
            .tailscale_ip
            .as_ref()
            .is_some_and(|ip| ip.parse().map_or(true, |ip| !eligible.contains(&ip)))
        {
            self.tailscale_ip = None;
            self.tailscale_seen = None;
            self.select_preferred_route();
            return true;
        }
        false
    }
}

/// Record the sender of an inbound session. Returns the peer as it now stands
/// and the ids dropped to keep peers known only from inbound sessions within
/// `MAX_INBOUND_ONLY_PEERS` (least recently heard from first).
pub(super) fn register_inbound_peer(
    peers: &mut HashMap<String, DiscoveredPeer>,
    sender_id: &str,
    sender_ip: &str,
) -> (DiscoveredPeer, Vec<String>) {
    let mut evicted = Vec::new();
    while !peers.contains_key(sender_id)
        && peers.values().filter(|peer| peer.inbound_only).count() >= MAX_INBOUND_ONLY_PEERS
    {
        let Some(oldest) = peers
            .values()
            .filter(|peer| peer.inbound_only)
            .min_by_key(|peer| peer.inbound_seen)
            .map(|peer| peer.id.clone())
        else {
            break;
        };
        peers.remove(&oldest);
        evicted.push(oldest);
    }
    let peer = peers
        .entry(sender_id.to_string())
        .or_insert_with(|| DiscoveredPeer::from_inbound(sender_id.to_string(), sender_ip));
    peer.observe_inbound(sender_ip);
    (peer.clone(), evicted)
}

/// Payload of `lan_files_received`. `files` and `file_details` hold at most
/// `MAX_EVENT_FILES` entries; `file_count` is the number of files written.
fn files_received_payload(sender_id: &str, received: &ReceivedFiles) -> serde_json::Value {
    let names: Vec<&str> = received
        .listed()
        .iter()
        .map(|(name, _, _)| name.as_str())
        .collect();
    let details: Vec<serde_json::Value> = received
        .listed()
        .iter()
        .map(|(name, path, size)| serde_json::json!({"name": name, "path": path, "size": size}))
        .collect();
    serde_json::json!({
        "peer_id": sender_id,
        "files": names,
        "file_details": details,
        "file_count": received.total(),
    })
}

/// Name shown for a peer found through mDNS. TXT values come from the
/// network: sanitize them exactly like an identity-probe alias.
fn mdns_peer_alias(raw: &str, peer_id: &str) -> String {
    let alias = sanitize_alias(raw);
    if alias.is_empty() {
        format!("Device-{}", peer_id.get(..8).unwrap_or(peer_id))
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

#[derive(Clone)]
pub struct ReceiveRoutingState {
    pub peer_folders: Arc<Mutex<HashMap<String, String>>>,
    pub default_out_folder: Arc<Mutex<String>>,
    pub sort_by_date: Arc<Mutex<bool>>,
}

struct IncomingSessionContext<'a> {
    handle: &'a AppHandle,
    receive_routing: &'a ReceiveRoutingState,
    discovered_peers: &'a Mutex<HashMap<String, DiscoveredPeer>>,
    sessions: &'a Arc<SessionLimiter>,
    #[cfg(not(target_os = "windows"))]
    tailnet_ips: &'a Mutex<HashSet<Ipv4Addr>>,
    tailnet_hints: &'a tokio::sync::mpsc::Sender<Ipv4Addr>,
    alias_rx: &'a tokio::sync::watch::Receiver<String>,
    device_type: &'a str,
    cancel: &'a CancellationToken,
}

/// What `LanService::start` hands a discovery run for accepting sessions.
pub struct InboundGate {
    /// Already bound: `start` reports a bind failure to its caller.
    pub listener: TcpListener,
    pub sessions: Arc<SessionLimiter>,
    /// Cancelled when the app quits. Every session is dropped, which removes
    /// its part file and closes its connection.
    pub shutdown: CancellationToken,
    /// True while a listener is bound; `get_status` reports it.
    pub listening: Arc<AtomicBool>,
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
) -> Result<MdnsSession, String> {
    let daemon = ServiceDaemon::new().map_err(|e| format!("Failed to create mDNS daemon: {e}"))?;
    if !local_ip.is_unspecified() {
        register_landrop_service(handle, &daemon, my_id, alias, device_type, local_ip);
    }
    match daemon.browse(MDNS_SERVICE_TYPE) {
        Ok(browse) => Ok(MdnsSession {
            daemon,
            browse: Some(browse),
        }),
        Err(e) => {
            let _ = daemon.shutdown();
            Err(format!("Failed to browse mDNS: {e}"))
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
        emit_log(
            handle,
            "warn",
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
            emit_log(
                handle,
                "warn",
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
        emit_log(
            handle,
            "warn",
            &format!(
                "Ignoring peer {} with no usable LAN IPv4 address",
                &peer_id[..8]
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
        emit_log(
            handle,
            "info",
            &format!(
                "Peer {} advertised IPs {}; using {}",
                &peer_id[..8],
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
async fn publish_mdns_peer(
    handle: &AppHandle,
    peers: &Mutex<HashMap<String, DiscoveredPeer>>,
    candidate: MdnsCandidate,
) {
    let MdnsCandidate {
        id,
        alias,
        device_type,
        caps,
        ip,
    } = candidate;
    let mut peers = peers.lock().await;
    let peer = peers.entry(id.clone()).or_insert_with(|| {
        DiscoveredPeer::new(id.clone(), alias.clone(), device_type.clone(), ip.clone())
    });
    peer.alias = alias;
    peer.device_type = device_type;
    peer.set_caps(caps);
    peer.observe_route(&ip);
    let peer = peer.clone();
    drop(peers);

    let _ = handle.emit("lan_peer_discovered", &peer);
}

struct MdnsContext {
    handle: AppHandle,
    cancel: CancellationToken,
    peers: Arc<Mutex<HashMap<String, DiscoveredPeer>>>,
    my_id: String,
    my_uuid: [u8; 16],
    device_type: String,
    alias_rx: tokio::sync::watch::Receiver<String>,
    /// Wakes the LAN scan when the local address changed.
    rescan: Arc<Notify>,
}

/// mDNS: announce this device, browse for others, verify what resolves.
/// Returns the daemon still running at cancellation, for its goodbye.
///
/// mDNS `ServiceRemoved` is not acted on: it is unreliable (spurious on
/// adapter changes and cache expiry). The route monitor decides when a peer
/// is gone, for peers found by mDNS and by TCP scans alike.
async fn run_mdns(context: MdnsContext, mut local_ip: Ipv4Addr) -> Option<ServiceDaemon> {
    let MdnsContext {
        handle,
        cancel,
        peers,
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
                let verified = probe_peer_id(&candidate.ip, &my_uuid).await.as_deref()
                    == Ok(candidate.id.as_str());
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
                emit_log(
                    &handle,
                    "info",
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
                            emit_log(
                                &handle,
                                "warn",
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
                    publish_mdns_peer(&handle, &peers, candidate).await;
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
                            let _ = existing.daemon.shutdown();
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
                        emit_log(&handle, "success", text);
                        session = Some(started);
                        start_at = None;
                        running_since = Some(time::Instant::now());
                    }
                    Err(error) => {
                        emit_log(
                            &handle,
                            "error",
                            &format!("{error}; retrying in {} s", recovery_delay.as_secs()),
                        );
                        // Linux-specific diagnostics: common causes are firewall blocking
                        // UDP 5353 or NetworkManager not enabling mDNS per connection.
                        #[cfg(target_os = "linux")]
                        {
                            if first_start {
                                emit_log(
                                    &handle,
                                    "warn",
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
                        emit_log(
                            &handle,
                            "error",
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

/// Run discovery: announce and browse over mDNS, accept TCP sessions on the
/// listener `LanService::start` bound, heal by LAN scan, track tailnet peers.
pub async fn run_discovery(
    handle: AppHandle,
    cancel: CancellationToken,
    identity: DeviceIdentity,
    discovered_peers: Arc<Mutex<HashMap<String, DiscoveredPeer>>>,
    receive_routing: ReceiveRoutingState,
    alias_rx: tokio::sync::watch::Receiver<String>,
    inbound: InboundGate,
) {
    let InboundGate {
        listener: tcp_listener,
        sessions,
        shutdown,
        listening,
    } = inbound;

    // Get our local LAN IP
    let local_ip = get_local_ipv4().unwrap_or(Ipv4Addr::UNSPECIFIED);
    emit_log(&handle, "info", &format!("Local IP: {}", local_ip));

    let my_id = identity.id.to_string();
    let tailnet_ips = Arc::new(Mutex::new(HashSet::new()));
    let (tailnet_hints, tailnet_hint_rx) = tokio::sync::mpsc::channel(64);
    let rescan = Arc::new(Notify::new());

    // ── Task 1: mDNS — register this device, browse for others ──
    let mdns_processor = tokio::spawn(run_mdns(
        MdnsContext {
            handle: handle.clone(),
            cancel: cancel.clone(),
            peers: discovered_peers.clone(),
            my_id: my_id.clone(),
            my_uuid: identity.id_bytes(),
            device_type: identity.device_type.clone(),
            alias_rx: alias_rx.clone(),
            rescan: rescan.clone(),
        },
        local_ip,
    ));

    // ── Task 2: TCP listener — accepts incoming transfers ──
    let cancel_tcp = cancel.clone();
    let handle_tcp = handle.clone();
    let my_uuid = identity.id_bytes();
    let peers_tcp = discovered_peers.clone();
    #[cfg(not(target_os = "windows"))]
    let tailnet_tcp = tailnet_ips.clone();
    let alias_tcp = alias_rx.clone();
    let device_type_tcp = identity.device_type.clone();
    let tcp_acceptor = tokio::spawn(async move {
        let mut listener: Option<TcpListener> = Some(tcp_listener);
        let mut consecutive_errors: u32 = 0;
        let mut last_capacity_warning: Option<Instant> = None;

        loop {
            // If accept keeps failing, the socket is dead (network change, sleep/wake).
            // Release the old socket first: binding the same port while it is still
            // held can never succeed.
            if consecutive_errors >= 5 {
                emit_log(&handle_tcp, "warn", "TCP listener unhealthy — rebinding...");
                listener = None;
                listening.store(false, Ordering::Relaxed);
                match TcpListener::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, TCP_PORT)).await {
                    Ok(new_listener) => {
                        listener = Some(new_listener);
                        listening.store(true, Ordering::Relaxed);
                        consecutive_errors = 0;
                        emit_log(&handle_tcp, "success", "TCP listener rebound successfully");
                    }
                    Err(e) => {
                        emit_log(&handle_tcp, "error", &format!("TCP rebind failed: {}", e));
                        tokio::select! {
                            _ = cancel_tcp.cancelled() => break,
                            _ = time::sleep(Duration::from_secs(3)) => {}
                        }
                        continue;
                    }
                }
            }
            let Some(active_listener) = listener.as_ref() else {
                consecutive_errors = consecutive_errors.max(5);
                continue;
            };

            let accepted = tokio::select! {
                _ = cancel_tcp.cancelled() => break,
                accepted = active_listener.accept() => accepted,
            };
            match accepted {
                Ok((stream, addr)) => {
                    consecutive_errors = 0;
                    // Every connection starts in the probe pool; it moves to
                    // the transfer pool when its first frame starts a unit.
                    let Some(permit) = sessions.try_admit(SessionStage::Pending, addr.ip()) else {
                        if last_capacity_warning
                            .is_none_or(|at| at.elapsed() >= Duration::from_secs(5))
                        {
                            emit_log(
                                &handle_tcp,
                                "warn",
                                &format!(
                                    "Incoming connection limit reached; refused {}",
                                    addr.ip()
                                ),
                            );
                            last_capacity_warning = Some(Instant::now());
                        }
                        drop(stream);
                        continue;
                    };
                    let task = sessions.track_task();
                    let handle_session = handle_tcp.clone();
                    let receive_routing = receive_routing.clone();
                    let peers_ref = peers_tcp.clone();
                    let sessions_ref = sessions.clone();
                    #[cfg(not(target_os = "windows"))]
                    let tailnet_ref = tailnet_tcp.clone();
                    let tailnet_hints = tailnet_hints.clone();
                    let alias_ref = alias_tcp.clone();
                    let device_type = device_type_tcp.clone();
                    let cancel_session = cancel_tcp.clone();
                    let shutdown_session = shutdown.clone();

                    tokio::spawn(async move {
                        // Dropped last, after the session and everything it owns.
                        let _task = task;
                        let context = IncomingSessionContext {
                            handle: &handle_session,
                            receive_routing: &receive_routing,
                            discovered_peers: &peers_ref,
                            sessions: &sessions_ref,
                            #[cfg(not(target_os = "windows"))]
                            tailnet_ips: &tailnet_ref,
                            tailnet_hints: &tailnet_hints,
                            alias_rx: &alias_ref,
                            device_type: &device_type,
                            cancel: &cancel_session,
                        };
                        let session = handle_incoming_session(stream, &my_uuid, &context, permit);
                        let outcome = tokio::select! {
                            biased;
                            // The app is quitting: dropping the session removes
                            // its part file and closes the connection, so the
                            // sender sees the failure.
                            _ = shutdown_session.cancelled() => return,
                            outcome = session => outcome,
                        };
                        if let Err(e) = outcome {
                            let _ = handle_session.emit(
                                "lan_log",
                                serde_json::json!({
                                    "level": "error",
                                    "text": format!("Incoming session error: {}", e),
                                }),
                            );
                            eprintln!("Incoming session error: {}", e);
                        }
                    });
                }
                Err(_) => {
                    consecutive_errors += 1;
                    // Back off so a persistent accept error cannot spin a core.
                    let backoff = Duration::from_millis(50 * u64::from(consecutive_errors.min(10)));
                    tokio::select! {
                        _ = cancel_tcp.cancelled() => break,
                        _ = time::sleep(backoff) => {}
                    }
                }
            }
        }
        // The listener closes with this task.
        listening.store(false, Ordering::Relaxed);
    });

    // ── Task 3: same-LAN TCP healer scan ──
    // mDNS can be lost or polluted by VPN/virtual interfaces. Probe only this
    // machine's /24 LAN and recover peers by their UUID handshake.
    let cancel_scan = cancel.clone();
    let handle_scan = handle.clone();
    let peers_scan = discovered_peers.clone();
    let my_id_scan = my_id.clone();
    let my_uuid_scan = identity.id_bytes();
    let lan_scanner = tokio::spawn(async move {
        let mut interval = time::interval(Duration::from_secs(30));

        loop {
            tokio::select! {
                _ = cancel_scan.cancelled() => break,
                _ = interval.tick() => {}
                // The local address changed: scan the new network now.
                _ = rescan.notified() => {}
            }

            let Some(local_ip) = get_local_ipv4() else {
                continue;
            };

            let mut probes = JoinSet::new();
            let mut candidates = same_lan_probe_ips(local_ip).into_iter();
            loop {
                while probes.len() < 16 {
                    let Some(ip) = candidates.next() else {
                        break;
                    };
                    let ip_string = ip.to_string();
                    let uuid = my_uuid_scan;
                    probes.spawn(async move {
                        probe_peer_id(&ip_string, &uuid)
                            .await
                            .ok()
                            .map(|peer_id| (peer_id, ip_string))
                    });
                }
                let result = tokio::select! {
                    _ = cancel_scan.cancelled() => return,
                    result = probes.join_next() => result,
                };
                let Some(result) = result else {
                    break;
                };
                let Ok(Some((raw_peer_id, ip))) = result else {
                    continue;
                };
                let Some(peer_id) = normalize_uuid(&raw_peer_id) else {
                    continue;
                };
                if peer_id == my_id_scan {
                    continue;
                }

                let mut peers = peers_scan.lock().await;
                let changed = peers
                    .get(&peer_id)
                    .is_none_or(|peer| peer.lan_ip.as_deref() != Some(&ip));
                let peer = peers.entry(peer_id.clone()).or_insert_with(|| {
                    DiscoveredPeer::new(
                        peer_id.clone(),
                        format!("Device-{}", &peer_id[..8]),
                        "desktop".into(),
                        ip.clone(),
                    )
                });
                peer.observe_route(&ip);
                let mut peer = peer.clone();
                drop(peers);

                // A UUID handshake carries no name. When mDNS hasn't named this
                // peer (multicast blocked, multi-homed hosts) or it was first
                // seen as an incoming connection, ask it once for its identity
                // so the user sees its real name and chat capabilities are known.
                let mut learned = false;
                if peer.known_caps().is_none()
                    && let Ok(info) = super::transfer::probe_peer_info(&ip, &my_uuid_scan).await
                    && info.id == peer_id
                {
                    let mut peers = peers_scan.lock().await;
                    if let Some(entry) = peers.get_mut(&peer_id) {
                        entry.alias = info.alias;
                        entry.device_type = info.device_type;
                        entry.set_caps(info.caps);
                        peer = entry.clone();
                        learned = true;
                    }
                }

                if changed || learned {
                    if changed {
                        emit_log(
                            &handle_scan,
                            "info",
                            &format!("LAN scan found {} at {}", &peer_id[..8], ip),
                        );
                    }
                    let _ = handle_scan.emit("lan_peer_discovered", &peer);
                }
            }
        }
    });

    let tailnet_scanner = tokio::spawn(run_tailnet_discovery(
        handle.clone(),
        cancel.clone(),
        identity.id_bytes(),
        my_id.clone(),
        discovered_peers.clone(),
        tailnet_ips,
        tailnet_hint_rx,
    ));
    let route_monitor = tokio::spawn(monitor_routes(
        handle.clone(),
        cancel.clone(),
        identity.id_bytes(),
        discovered_peers,
    ));
    let (mdns, ..) = tokio::join!(
        mdns_processor,
        tcp_acceptor,
        lan_scanner,
        tailnet_scanner,
        route_monitor
    );

    // Graceful shutdown — send mDNS goodbye
    if let Ok(Some(mdns)) = mdns {
        let _ = mdns.shutdown();
    }
}

/// Incremental DNS classification may add candidates rapidly. Pure additions
/// must not repeatedly cancel working probes; revocation always takes priority.
fn inventory_preserves_sweep(
    previous: &HashSet<Ipv4Addr>,
    next: &Result<HashSet<Ipv4Addr>, String>,
    same_generation: bool,
) -> bool {
    same_generation && next.as_ref().is_ok_and(|next| previous.is_subset(next))
}

async fn run_tailnet_discovery(
    handle: AppHandle,
    cancel: CancellationToken,
    my_uuid: [u8; 16],
    my_id: String,
    peers: Arc<Mutex<HashMap<String, DiscoveredPeer>>>,
    tailnet_ips: Arc<Mutex<HashSet<Ipv4Addr>>>,
    mut hints: tokio::sync::mpsc::Receiver<Ipv4Addr>,
) {
    let mut schedule = tailscale::ProbeSchedule::default();
    let mut last_status = String::new();
    #[cfg(target_os = "windows")]
    let mut unknown_window = (Instant::now(), 4_usize);
    let inventory_cancel = cancel.child_token();
    let (inventory_tx, mut inventory_rx) =
        tokio::sync::watch::channel(Err("Checking installed Tailscale routes".to_string()));
    let inventory_worker = tokio::spawn(tailscale::run_inventory(
        inventory_cancel.clone(),
        inventory_tx,
    ));
    'inventory: loop {
        let result = inventory_rx.borrow_and_update().clone();
        let (ips, state, message) = match result {
            Ok(ips) => (
                ips,
                "available",
                "Tailscale connected; discovering running LanDrop devices".to_string(),
            ),
            Err(error) => (HashSet::new(), "unavailable", error),
        };
        if message != last_status {
            let _ = handle.emit(
                "tailscale_status",
                serde_json::json!({"state": state, "message": message}),
            );
            emit_log(&handle, "info", &message);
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
                    let _ = handle.emit("lan_peer_lost", serde_json::json!({"id": id}));
                    false
                } else {
                    let _ = handle.emit("lan_peer_discovered", peer.clone());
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
            if unknown_window.0.elapsed() >= tailscale::DISCOVERY_COOLDOWN {
                unknown_window = (Instant::now(), 4);
            }
            schedule.select_admitted(&ips, &confirmed, Instant::now(), |ip| {
                if !super::windows_tailnet::classification_unknown(ip) {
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
        let sweep_generation = ips.iter().find_map(|ip| {
            super::windows_tailnet::binding_for(*ip).map(|binding| binding.generation)
        });
        let mut inventory_pending = false;
        let mut probes = JoinSet::new();
        loop {
            while probes.len() < tailscale::PROBE_CONCURRENCY {
                let Some(ip) = candidates.next() else {
                    break;
                };
                #[cfg(target_os = "windows")]
                let binding = super::windows_tailnet::binding_for(ip);
                probes.spawn(async move {
                    let result = super::transfer::probe_peer_info(&ip.to_string(), &my_uuid).await;
                    #[cfg(target_os = "windows")]
                    let result = if binding.is_some()
                        && binding == super::windows_tailnet::binding_for(ip)
                    {
                        result
                    } else {
                        Err("Tailscale route changed during discovery".into())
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
                        super::windows_tailnet::binding_for(*ip).map(|binding| binding.generation)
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
            let Some(super::transfer::PeerInfo {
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
                .and_then(super::windows_tailnet::binding_for)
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
                tailscale::mobile::remember(ip);
            }
            let _ = handle.emit("lan_peer_discovered", peer);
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
            tailscale::DISCOVERY_COOLDOWN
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
    let _ = inventory_worker.await;
    tailnet_ips.lock().await.clear();
    let empty = HashSet::new();
    peers.lock().await.retain(|id, peer| {
        if !peer.retain_tailnet_route(&empty) {
            return true;
        }
        if peer.ip.is_empty() {
            let _ = handle.emit("lan_peer_lost", serde_json::json!({"id": id}));
            false
        } else {
            let _ = handle.emit("lan_peer_discovered", peer.clone());
            true
        }
    });
    let _ = handle.emit(
        "tailscale_status",
        serde_json::json!({"state":"stopped", "message":"Discovery stopped"}),
    );
}

/// TCP-scan-only peers also expire, even if no mDNS goodbye ever arrives.
async fn monitor_routes(
    handle: AppHandle,
    cancel: CancellationToken,
    my_uuid: [u8; 16],
    peers: Arc<Mutex<HashMap<String, DiscoveredPeer>>>,
) {
    let mut interval = time::interval(Duration::from_secs(15));
    interval.set_missed_tick_behavior(time::MissedTickBehavior::Delay);
    loop {
        tokio::select! { _ = cancel.cancelled() => return, _ = interval.tick() => {} }
        let checked_at = Instant::now();
        let snapshot: Vec<_> = peers
            .lock()
            .await
            .values()
            .flat_map(|peer| {
                peer.monitored_ips()
                    .into_iter()
                    .map(|ip| (peer.id.clone(), ip))
            })
            .collect();
        let mut candidates = snapshot.into_iter();
        let mut probes = JoinSet::new();
        loop {
            while probes.len() < 16 {
                let Some((id, ip)) = candidates.next() else {
                    break;
                };
                probes.spawn(async move {
                    let alive = if ip.parse().is_ok_and(tailscale::is_tailscale_ipv4) {
                        super::transfer::probe_peer_info(&ip, &my_uuid)
                            .await
                            .is_ok_and(|info| info.id == id)
                    } else {
                        probe_peer_id(&ip, &my_uuid)
                            .await
                            .is_ok_and(|found| found == id)
                    };
                    (id, ip, alive)
                });
            }
            let result = tokio::select! { _ = cancel.cancelled() => return, result = probes.join_next() => result };
            let Some(result) = result else {
                break;
            };
            let Ok((id, ip, alive)) = result else {
                continue;
            };
            if alive {
                continue;
            }
            let mut peers = peers.lock().await;
            let Some(peer) = peers.get_mut(&id) else {
                continue;
            };
            peer.forget_route_before(&ip, checked_at);
            if peer.ip.is_empty() {
                peers.remove(&id);
                let _ = handle.emit("lan_peer_lost", serde_json::json!({"id": id}));
            } else {
                let _ = handle.emit("lan_peer_discovered", peer.clone());
            }
        }
    }
}

/// Handle a single incoming TCP session: identify the peer, answer a probe or
/// receive the session's one unit, close. `admission` is the session's slot
/// in the probe pool.
async fn handle_incoming_session(
    stream: TcpStream,
    my_uuid: &[u8; 16],
    context: &IncomingSessionContext<'_>,
    admission: SessionPermit,
) -> Result<(), String> {
    // Extract sender IP before moving stream into Connection
    let sender_addr = stream
        .peer_addr()
        .map_err(|e| format!("Failed to read peer address: {}", e))?;
    let sender_ip = sender_addr.ip().to_string();

    #[cfg(target_os = "windows")]
    let allowed_tailnet = match (stream.local_addr().map(|addr| addr.ip()), sender_addr.ip()) {
        (Ok(IpAddr::V4(local)), IpAddr::V4(remote)) => {
            super::windows_tailnet::inbound_allowed(local, remote)
        }
        _ => false,
    };
    #[cfg(not(target_os = "windows"))]
    let allowed_tailnet = match (stream.local_addr().map(|addr| addr.ip()), sender_addr.ip()) {
        (Ok(IpAddr::V4(local)), IpAddr::V4(ip)) => {
            let known = context.tailnet_ips.lock().await.contains(&ip);
            // Phones (and desktops without the Tailscale CLI) have no peer list;
            // a connection to our own tunnel address came through Tailscale.
            let tunnel =
                !known && tailscale::arrived_over_tunnel(local, ip, tailscale::local_tunnel_ipv4());
            #[cfg(any(target_os = "android", target_os = "ios"))]
            if tunnel {
                tailscale::mobile::remember(ip);
            }
            known || tunnel
        }
        (_, IpAddr::V4(ip)) => context.tailnet_ips.lock().await.contains(&ip),
        _ => false,
    };
    #[cfg(target_os = "windows")]
    let incoming_binding = match sender_addr.ip() {
        IpAddr::V4(ip) if allowed_tailnet => super::windows_tailnet::binding_for(ip),
        _ => None,
    };
    if !is_current_lan_peer_ip(&sender_ip) && !allowed_tailnet {
        return Err(format!(
            "Rejected connection from {sender_ip}: outside the current LAN and connected tailnet"
        ));
    }

    let (conn, sender_id) = Connection::from_incoming(stream, my_uuid).await?;
    #[cfg(target_os = "windows")]
    let check_tailnet_binding = || -> Result<(), String> {
        if allowed_tailnet {
            let current = match sender_addr.ip() {
                IpAddr::V4(ip) => super::windows_tailnet::binding_for(ip),
                _ => None,
            };
            if incoming_binding.is_none() || incoming_binding != current {
                return Err("Tailscale route changed during incoming session".into());
            }
        }
        Ok(())
    };
    #[cfg(target_os = "windows")]
    check_tailnet_binding()?;
    // Probes must never manufacture a visible sender: a UUID handshake does
    // not prove that the initiating device has a running listener.
    let first_message = match conn.recv_message().await? {
        None => return Ok(()),
        Some(super::protocol::Message::Discover) => {
            #[cfg(target_os = "windows")]
            check_tailnet_binding()?;
            let alias = context.alias_rx.borrow().clone();
            conn.send_message(&super::protocol::Message::Identity {
                app: "LanDrop".into(),
                alias,
                device_type: context.device_type.to_string(),
                caps: local_caps(),
            })
            .await?;
            // A bounded reciprocal hint makes app startup visible even when
            // the friend's Tailscale route existed throughout our backoff.
            // Only a successful reverse listener probe can publish the peer.
            if allowed_tailnet && let IpAddr::V4(ip) = sender_addr.ip() {
                let _ = context.tailnet_hints.try_send(ip);
            }
            return Ok(());
        }
        Some(super::protocol::Message::Identity { .. }) => {
            return Err("Unexpected identity response".into());
        }
        Some(super::protocol::Message::Done) => return Ok(()),
        Some(super::protocol::Message::Ack { .. }) => {
            return Err("Unexpected acknowledgement without a transfer".into());
        }
        Some(message) => message,
    };

    // The first frame starts a unit, so this is a transfer and no longer a
    // probe: it takes a transfer slot and gives its probe slot back. Probes
    // returned above and never reach this point.
    let Some(_transfer) = context
        .sessions
        .try_admit(SessionStage::Transfer, sender_addr.ip())
    else {
        let unit_id = match &first_message {
            Message::Text { id, .. } | Message::Batch { id, .. } => id.as_deref(),
            Message::Chat { id, .. } => Some(id.as_str()),
            _ => None,
        };
        // Best effort: a text sender reads this after its `done`.
        if let Some(id) = unit_id {
            let _ = send_ack(&conn, id, Err("receiver is busy")).await;
        }
        return Err(format!(
            "Rejected transfer from {sender_ip}: incoming transfer limit reached"
        ));
    };
    drop(admission);

    // Look up output folder: per-peer override → global default → Downloads
    let out_folder = {
        let folders = context.receive_routing.peer_folders.lock().await;
        match folders.get(&sender_id) {
            Some(f) if !f.is_empty() => f.clone(),
            _ => {
                let default = context.receive_routing.default_out_folder.lock().await;
                if default.is_empty() {
                    String::new()
                } else {
                    default.clone()
                }
            }
        }
    };
    let sort_into_date_folder = *context.receive_routing.sort_by_date.lock().await;

    // Register the sender in discovered_peers so that a reply can reach it.
    // Its address is only a fallback route: the UUID it claims is not
    // authenticated, so it never replaces a route learned from discovery.
    let sender_alias = {
        let mut peers = context.discovered_peers.lock().await;
        #[cfg(target_os = "windows")]
        check_tailnet_binding()?;
        if context.cancel.is_cancelled() {
            return Err("Discovery stopped before the incoming session started".into());
        }
        let (peer, evicted) = register_inbound_peer(&mut peers, &sender_id, &sender_ip);
        drop(peers);
        for id in evicted {
            let _ = context
                .handle
                .emit("lan_peer_lost", serde_json::json!({"id": id}));
        }
        // Always emit the peer to the frontend on inbound traffic.
        // This rehydrates the UI if discovery is stale or the user removed the chip locally.
        let _ = context.handle.emit("lan_peer_discovered", &peer);
        peer.alias
    };

    // A session carries exactly one unit, as every released sender sends it:
    // `text`, `done` | `chat`, `done` | `batch`, files, `done`. Whatever
    // follows the unit other than `done` ends the session with an error, so
    // one connection cannot loop frames for ever. LanDrop 1.6.12 and older
    // text senders close immediately after Text, so that one clean-EOF case
    // is retained.
    #[cfg(target_os = "windows")]
    check_tailnet_binding()?;
    match first_message {
        Message::Text {
            text,
            id,
            reply_to,
            reply_preview,
            sent_at,
        } => {
            emit_android_receive_notification(
                context.handle,
                &sender_alias,
                &notification_text_preview(&text),
            );
            let mut payload = serde_json::json!({"peer_id": sender_id, "text": text});
            if let Some(id) = &id {
                payload["id"] = id.as_str().into();
            }
            if let Some(reply_to) = reply_to {
                payload["reply_to"] = reply_to.into();
            }
            if let Some(preview) = reply_preview {
                payload["reply_preview"] = preview.into();
            }
            if let Some(sent_at) = sent_at {
                payload["sent_at"] = sent_at.into();
            }
            let emitted = context.handle.emit("lan_text_received", payload);
            // Acknowledge v2 senders once the event reached the app, refuse
            // otherwise. 1.8.x senders send no id and therefore never receive
            // an unexpected frame.
            ack_committed_unit(&conn, id.as_deref(), emitted).await?;
            expect_unit_end(&conn, true).await?;
        }
        Message::Chat {
            kind,
            id,
            text,
            emoji,
        } => {
            let ack_id = id.clone();
            match ChatEvent::from_frame(&kind, id, text, emoji) {
                Some(event) => {
                    let mut payload = serde_json::json!({
                        "peer_id": sender_id,
                        "kind": kind,
                        "id": event.id(),
                    });
                    match &event {
                        ChatEvent::Edit { text, .. } => payload["text"] = text.as_str().into(),
                        ChatEvent::React { emoji, .. } => {
                            payload["emoji"] = emoji.as_deref().into();
                        }
                        ChatEvent::Delete { .. } => {}
                    }
                    let emitted = context.handle.emit("lan_chat_event", payload);
                    ack_committed_unit(&conn, Some(&ack_id), emitted).await?;
                }
                None => {
                    let _ = send_ack(&conn, &ack_id, Err("Unsupported chat event")).await;
                }
            }
            expect_unit_end(&conn, false).await?;
        }
        Message::File { name, size } => {
            // No released sender starts a session with a bare file, but the
            // frame is part of protocol v1. It takes part in the same
            // start/terminal activity contract as batches. The frontend
            // uses it to avoid closing the app for an update mid-receive.
            let mut progress = ReceiveProgress::new(
                ProgressSink {
                    handle: Some(context.handle),
                    message_id: None,
                    peer_id: Some(&sender_id),
                },
                1,
            );
            progress.begin_file(size);
            progress.emit("start", None);
            let path = match super::transfer::receive_file(
                &conn,
                &name,
                size,
                &out_folder,
                sort_into_date_folder,
                Some(&mut progress),
            )
            .await
            {
                Ok(path) => path,
                Err(error) => {
                    progress.emit_error(&error);
                    return Err(format!("File receive error: {error}"));
                }
            };
            progress.finish_file(&name);
            emit_android_receive_notification(
                context.handle,
                &sender_alias,
                &format!("Received {}", name),
            );
            let mut received = ReceivedFiles::default();
            received.push(name, path, size);
            let _ = context.handle.emit(
                "lan_files_received",
                files_received_payload(&sender_id, &received),
            );
            progress.emit("done", None);
            expect_unit_end(&conn, false).await?;
        }
        Message::Batch {
            count,
            id,
            reply_to,
            reply_preview,
        } => {
            let mut received = ReceivedFiles::default();
            let mut progress = ReceiveProgress::new(
                ProgressSink {
                    handle: Some(context.handle),
                    message_id: id.as_deref(),
                    peer_id: Some(&sender_id),
                },
                count,
            );
            let outcome = super::transfer::receive_batch_into(
                &conn,
                count,
                &out_folder,
                sort_into_date_folder,
                &mut progress,
                &mut received,
            )
            .await;
            let mut emitted = Ok(());
            if !received.is_empty() {
                let body = match (received.total(), received.listed().first(), outcome.is_ok()) {
                    (1, Some((name, _, _)), true) => format!("Received {name}"),
                    (n, _, true) => format!("Received {n} items"),
                    (n, _, false) => {
                        format!("Received {n} of {count} items before the transfer failed")
                    }
                };
                emit_android_receive_notification(context.handle, &sender_alias, &body);
                // Files already finalized on disk are reported even when the
                // batch fails later, so they appear in the conversation.
                let mut payload = files_received_payload(&sender_id, &received);
                payload["partial"] = outcome.is_err().into();
                payload["expected_files"] = count.into();
                if let Some(id) = &id {
                    payload["id"] = id.as_str().into();
                }
                if let Some(preview) = &reply_preview {
                    payload["reply_preview"] = preview.as_str().into();
                }
                if let Some(reply_to) = &reply_to {
                    payload["reply_to"] = reply_to.as_str().into();
                }
                emitted = context.handle.emit("lan_files_received", payload);
            }
            if let Err(error) = outcome {
                progress.emit_error(&error);
                // Best effort: only reaches the sender if it is still
                // reading, i.e. the failure happened after its `done`. The
                // peer is not authenticated: it gets a category, while the
                // detail (paths, free space) stays in the local log.
                if let Some(id) = &id {
                    let _ = send_ack(&conn, id, Err(nack_reason(&error))).await;
                }
                return Err(format!("Batch receive error: {error}"));
            }
            // The batch consumed its own `done`.
            ack_committed_unit(&conn, id.as_deref(), emitted).await?;
        }
        Message::Dir { .. } => {
            return Err("Unexpected directory marker outside a batch".into());
        }
        Message::Done | Message::Ack { .. } | Message::Discover | Message::Identity { .. } => {
            return Err("Unexpected control message at the start of a transfer".into());
        }
    }
    #[cfg(target_os = "windows")]
    check_tailnet_binding()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::DiscoveredPeer;
    use super::{
        choose_peer_ipv4, is_bad_interface, is_same_lan_ipv4, is_usable_ipv4,
        local_interface_score, notification_text_preview, peer_address_score, private_ipv4_score,
        same_lan_probe_ips, service_fullname, service_instance_name,
    };
    use mdns_sd::ScopedIp;
    use std::net::{IpAddr, Ipv4Addr};

    fn scoped(a: u8, b: u8, c: u8, d: u8) -> ScopedIp {
        ScopedIp::from(IpAddr::V4(Ipv4Addr::new(a, b, c, d)))
    }

    use super::{
        MAX_INBOUND_ONLY_PEERS, MAX_PENDING_SESSIONS, MAX_PENDING_SESSIONS_PER_IP,
        MAX_TRANSFER_SESSIONS, MAX_TRANSFER_SESSIONS_PER_IP, MDNS_VERIFY_QUEUE, MdnsCandidate,
        SessionLimiter, SessionStage, VerifyQueue, bind_listener, files_received_payload,
        local_address_change, mdns_peer_alias, register_inbound_peer,
    };
    use crate::lan::transfer::{MAX_EVENT_FILES, ReceivedFiles};
    use std::collections::HashMap;
    use std::sync::Arc;

    fn host(last: u8) -> IpAddr {
        IpAddr::V4(Ipv4Addr::new(192, 168, 1, last))
    }

    fn known_peer() -> DiscoveredPeer {
        DiscoveredPeer::new(
            "550e8400-e29b-41d4-a716-446655440000".into(),
            "Colleague".into(),
            "desktop".into(),
            "192.168.1.2".into(),
        )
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

    #[tokio::test(flavor = "current_thread")]
    async fn a_port_that_cannot_be_bound_is_an_error_for_the_caller() {
        // Another listener (an old instance, another program) holds the port.
        let holder = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let std::net::SocketAddr::V4(address) = holder.local_addr().unwrap() else {
            panic!("expected an IPv4 listener");
        };
        let mut log = Vec::new();
        let error = bind_listener(
            address,
            3,
            std::time::Duration::from_millis(1),
            |level, text| log.push((level.to_string(), text.to_string())),
        )
        .await
        .unwrap_err();
        assert!(error.contains(&address.port().to_string()), "{error}");
        assert_eq!(log.len(), 3, "{log:?}");
        assert_eq!(log[2].0, "error");

        // Once the port is free the same call succeeds.
        drop(holder);
        let listener = bind_listener(address, 3, std::time::Duration::from_millis(1), |_, _| {})
            .await
            .unwrap();
        assert_eq!(listener.local_addr().unwrap().port(), address.port());
    }

    // ── Unauthenticated routes and fan-out ──

    #[test]
    fn inbound_session_cannot_displace_or_outrank_a_discovery_route() {
        // A LAN host claims a known peer's id from another address.
        let mut peer = known_peer();
        peer.observe_inbound("192.168.1.66");
        assert_eq!(
            peer.ip, "192.168.1.2",
            "sends still go to the verified route"
        );
        assert_eq!(peer.lan_ip.as_deref(), Some("192.168.1.2"));
        assert_eq!(peer.route_ips(), ["192.168.1.2"]);
        assert_eq!(peer.inbound_route(), Some("192.168.1.66"));

        // The fallback is used only once discovery has no route left.
        peer.forget_route_before("192.168.1.2", std::time::Instant::now());
        assert_eq!(peer.ip, "192.168.1.66");
        assert_eq!(peer.network, "lan");
        assert_eq!(peer.lan_ip, None, "nothing verified that address");

        // A verified probe of that address makes it a discovery route.
        peer.observe_route("192.168.1.66");
        assert_eq!(peer.lan_ip.as_deref(), Some("192.168.1.66"));
        assert_eq!(peer.inbound_route(), None);

        // A tailnet-verified peer is not rerouted to a LAN host either.
        let mut remote = DiscoveredPeer::new(
            "device-id".into(),
            "Friend".into(),
            "desktop".into(),
            "100.100.1.2".into(),
        );
        remote.observe_inbound("192.168.1.66");
        assert_eq!(remote.ip, "100.100.1.2");
        assert_eq!(remote.network, "tailscale");

        // An inbound session from the verified address changes nothing.
        let mut same = known_peer();
        same.observe_inbound("192.168.1.2");
        assert_eq!(same.inbound_route(), None);
        assert_eq!(same.route_ips(), ["192.168.1.2"]);

        // A dead fallback is forgotten like any other route.
        let mut stranger = DiscoveredPeer::from_inbound("device-id".into(), "192.168.1.66");
        assert_eq!(stranger.ip, "192.168.1.66");
        assert!(stranger.route_ips().is_empty());
        stranger.forget_route_before("192.168.1.66", std::time::Instant::now());
        assert!(stranger.ip.is_empty());
    }

    #[test]
    fn peers_known_only_from_inbound_sessions_are_bounded() {
        let mut peers = HashMap::new();
        let known = known_peer();
        peers.insert(known.id.clone(), known.clone());
        let id = |index: usize| format!("00000000-0000-4000-8000-{index:012}");

        let mut evicted = Vec::new();
        for index in 0..MAX_INBOUND_ONLY_PEERS + 10 {
            let (peer, dropped) = register_inbound_peer(&mut peers, &id(index), "192.168.1.66");
            assert_eq!(peer.id, id(index));
            assert_eq!(peer.alias, format!("Device-{}", &id(index)[..8]));
            evicted.extend(dropped);
        }
        assert_eq!(peers.len(), MAX_INBOUND_ONLY_PEERS + 1);
        assert!(
            peers.contains_key(&known.id),
            "discovered peers are never evicted"
        );
        // The oldest claims went first.
        assert_eq!(evicted, (0..10).map(id).collect::<Vec<_>>());
        assert!(peers.contains_key(&id(MAX_INBOUND_ONLY_PEERS + 9)));

        // A sender that is already known evicts nobody.
        let (_, dropped) = register_inbound_peer(&mut peers, &known.id, "192.168.1.66");
        assert!(dropped.is_empty());
        let (_, dropped) = register_inbound_peer(&mut peers, &id(20), "192.168.1.66");
        assert!(dropped.is_empty());
        assert_eq!(peers.len(), MAX_INBOUND_ONLY_PEERS + 1);

        // Once discovery confirms a peer it no longer counts against the cap.
        peers
            .get_mut(&id(20))
            .unwrap()
            .observe_route("192.168.1.20");
        let (_, dropped) = register_inbound_peer(&mut peers, &id(999), "192.168.1.66");
        assert!(dropped.is_empty());
        assert_eq!(peers.len(), MAX_INBOUND_ONLY_PEERS + 2);
    }

    #[test]
    fn files_received_event_lists_at_most_the_cap_and_reports_the_true_count() {
        let mut one = ReceivedFiles::default();
        one.push("a.txt".into(), "C:/in/a.txt".into(), 3);
        assert_eq!(
            files_received_payload("peer-1", &one),
            serde_json::json!({
                "peer_id": "peer-1",
                "files": ["a.txt"],
                "file_details": [{"name": "a.txt", "path": "C:/in/a.txt", "size": 3}],
                "file_count": 1,
            })
        );

        let mut many = ReceivedFiles::default();
        for index in 0..MAX_EVENT_FILES + 300 {
            many.push(format!("f{index}"), format!("C:/in/f{index}"), 1);
        }
        let payload = files_received_payload("peer-1", &many);
        assert_eq!(payload["files"].as_array().unwrap().len(), MAX_EVENT_FILES);
        assert_eq!(
            payload["file_details"].as_array().unwrap().len(),
            MAX_EVENT_FILES
        );
        assert_eq!(payload["file_count"], MAX_EVENT_FILES + 300);
    }

    // ── mDNS ──

    #[test]
    fn mdns_alias_is_sanitized_like_a_probe_alias() {
        let id = "550e8400-e29b-41d4-a716-446655440000";
        assert_eq!(mdns_peer_alias("  Studio\tPC\u{7}\n", id), "StudioPC");
        assert_eq!(
            mdns_peer_alias(&"x".repeat(200), id).len(),
            crate::lan::identity::MAX_ALIAS_BYTES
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
    fn same_device_merges_routes_and_prefers_lan_in_either_discovery_order() {
        for routes in [
            ["100.100.1.2", "192.168.1.2"],
            ["192.168.1.2", "100.100.1.2"],
        ] {
            let mut peer = DiscoveredPeer::new(
                "device-id".into(),
                "Colleague".into(),
                "desktop".into(),
                routes[0].into(),
            );
            peer.observe_route(routes[1]);
            assert_eq!(peer.route_ips(), ["192.168.1.2", "100.100.1.2"]);
            assert_eq!(peer.ip, "192.168.1.2");
            assert_eq!(peer.network, "lan");
            assert_eq!(peer.id, "device-id");
        }
    }

    #[test]
    fn losing_lan_preserves_tailnet_then_last_route_expires() {
        let mut peer = DiscoveredPeer::new(
            "device-id".into(),
            "Colleague".into(),
            "desktop".into(),
            "192.168.1.2".into(),
        );
        peer.observe_route("100.100.1.2");
        peer.forget_route_before("192.168.1.2", std::time::Instant::now());
        assert_eq!(peer.network, "tailscale");
        assert_eq!(peer.ip, "100.100.1.2");
        assert_eq!(peer.lan_ip, None);
        peer.forget_route_before("100.100.1.2", std::time::Instant::now());
        assert!(peer.ip.is_empty());
        assert!(peer.route_ips().is_empty());
    }

    #[test]
    fn inventory_revocation_preserves_lan_and_never_creates_visible_peers() {
        let mut peer = DiscoveredPeer::new(
            "device-id".into(),
            "Colleague".into(),
            "desktop".into(),
            "192.168.1.2".into(),
        );
        peer.observe_route("100.100.1.2");
        let eligible = std::collections::HashSet::from([Ipv4Addr::new(100, 100, 1, 2)]);
        assert!(!peer.retain_tailnet_route(&eligible));
        assert!(peer.retain_tailnet_route(&std::collections::HashSet::new()));
        assert_eq!(peer.ip, "192.168.1.2");
        assert_eq!(peer.network, "lan");
        assert!(peer.tailscale_ip.is_none());
        assert!(!peer.retain_tailnet_route(&eligible));
        assert!(peer.tailscale_ip.is_none());
        peer.forget_route_before("192.168.1.2", std::time::Instant::now());
        peer.observe_route("100.100.1.2");
        assert!(peer.retain_tailnet_route(&std::collections::HashSet::new()));
        assert!(peer.ip.is_empty());
    }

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

    #[test]
    fn stale_probe_result_does_not_remove_a_newly_rediscovered_route() {
        let mut peer = DiscoveredPeer::new(
            "device-id".into(),
            "Colleague".into(),
            "desktop".into(),
            "192.168.1.2".into(),
        );
        let old_probe = std::time::Instant::now();
        peer.observe_route("192.168.1.2");
        peer.forget_route_before("192.168.1.2", old_probe);
        assert_eq!(peer.ip, "192.168.1.2");
    }

    #[test]
    fn tailnet_address_is_not_a_lan_scan_interface() {
        assert!(!is_usable_ipv4(Ipv4Addr::new(100, 100, 1, 2)));
        assert!(is_bad_interface("Tailscale"));
        assert!(is_bad_interface("tailscale0"));
    }

    #[test]
    fn scores_private_ranges_in_preference_order() {
        // 192.168/16 beats 172.16-31 beats 10/8 beats anything public.
        assert!(
            private_ipv4_score(Ipv4Addr::new(192, 168, 1, 5))
                > private_ipv4_score(Ipv4Addr::new(172, 20, 1, 5))
        );
        assert!(
            private_ipv4_score(Ipv4Addr::new(172, 20, 1, 5))
                > private_ipv4_score(Ipv4Addr::new(10, 0, 0, 5))
        );
        assert!(
            private_ipv4_score(Ipv4Addr::new(10, 0, 0, 5))
                > private_ipv4_score(Ipv4Addr::new(8, 8, 8, 8))
        );
        // 172.15 and 172.32 are outside the private block.
        assert_eq!(private_ipv4_score(Ipv4Addr::new(172, 15, 0, 1)), 1);
        assert_eq!(private_ipv4_score(Ipv4Addr::new(172, 32, 0, 1)), 1);
        assert_eq!(private_ipv4_score(Ipv4Addr::new(172, 16, 0, 1)), 20);
        assert_eq!(private_ipv4_score(Ipv4Addr::new(172, 31, 0, 1)), 20);
    }

    #[test]
    fn rejects_unusable_ipv4_addresses() {
        assert!(is_usable_ipv4(Ipv4Addr::new(192, 168, 0, 2)));
        assert!(!is_usable_ipv4(Ipv4Addr::LOCALHOST));
        assert!(!is_usable_ipv4(Ipv4Addr::UNSPECIFIED));
        assert!(!is_usable_ipv4(Ipv4Addr::new(224, 0, 0, 251)));
        // Link-local autoconfiguration
        assert!(!is_usable_ipv4(Ipv4Addr::new(169, 254, 1, 1)));
    }

    #[test]
    fn penalizes_virtual_and_vpn_interfaces() {
        assert!(is_bad_interface("wg0"));
        assert!(is_bad_interface("vEthernet (WSL)"));
        assert!(is_bad_interface("Hyper-V Virtual Adapter"));
        assert!(!is_bad_interface("Wi-Fi"));
        assert!(!is_bad_interface("eth0"));

        let ip = Ipv4Addr::new(192, 168, 1, 10);
        assert!(local_interface_score("Wi-Fi", ip) > local_interface_score("wg0", ip));
        // Unusable addresses are ruled out entirely, whatever the interface.
        assert_eq!(local_interface_score("Wi-Fi", Ipv4Addr::LOCALHOST), -1000);
    }

    #[test]
    fn scores_peers_only_on_the_local_lan() {
        let local = Ipv4Addr::new(192, 168, 1, 10);
        assert!(is_same_lan_ipv4(local, Ipv4Addr::new(192, 168, 1, 44)));
        assert!(!is_same_lan_ipv4(local, Ipv4Addr::new(192, 168, 2, 44)));

        assert!(peer_address_score(local, Ipv4Addr::new(192, 168, 1, 44)) > 0);
        assert_eq!(
            peer_address_score(local, Ipv4Addr::new(10, 0, 0, 44)),
            -1000
        );
        assert_eq!(peer_address_score(local, Ipv4Addr::LOCALHOST), -1000);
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

    #[test]
    fn builds_notification_previews_within_bounds() {
        assert_eq!(notification_text_preview("   "), "New message received");
        assert_eq!(notification_text_preview("  hello  "), "hello");

        let long = "a".repeat(300);
        let preview = notification_text_preview(&long);
        assert!(preview.ends_with("..."));
        assert_eq!(preview.chars().count(), 163);

        // Multi-byte input is truncated by chars, never mid-encoding.
        let emoji = "🦀".repeat(300);
        let preview = notification_text_preview(&emoji);
        assert!(preview.ends_with("..."));
        assert_eq!(preview.chars().count(), 163);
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
