pub mod discovery;
pub mod identity;
pub mod protocol;
pub mod tailscale;
pub mod transfer;
#[cfg(target_os = "windows")]
pub mod windows_tailnet;

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::{Mutex, watch};
use tokio::task::{JoinHandle, JoinSet};
use tokio_util::sync::CancellationToken;

use discovery::DiscoveredPeer;
use identity::DeviceIdentity;
use identity::normalize_uuid;
use protocol::{CAP_ACK, CAP_CHAT, ChatEvent, TCP_PORT};
use transfer::{ProgressSink, SendStatus, UnitMeta};

/// How long a peer that a full /24 sweep did not find is not swept for again.
/// A sweep takes about 11 s (253 hosts, 16 at a time, 700 ms each). The
/// periodic LAN scan runs every 30 s and, with mDNS, finds a peer that comes
/// back, so sweeping again for every queued message only delays each failure.
const SWEEP_NEGATIVE_TTL: Duration = Duration::from_secs(30);
/// Peers remembered as not found. Ids come from the UI, so the memory is capped.
const SWEEP_MEMORY_LIMIT: usize = 256;
/// Upper bound for finding a route before a send. Two dead routes (3 s each)
/// and a full sweep (about 11 s) fit; with more dead routes the sweep is cut
/// short. Before, this phase had no bound.
const RESOLVE_PEER_DEADLINE: Duration = Duration::from_secs(20);
/// Upper bound for an edit, delete or reaction, from command to
/// acknowledgement. These have no cancel button and no progress display.
const CHAT_EVENT_DEADLINE: Duration = Duration::from_secs(30);
/// How long Quit waits for cancelled receives to delete their part files.
#[cfg(desktop)]
pub const QUIT_CLEANUP_GRACE: Duration = Duration::from_secs(2);

/// Peers that a recent /24 sweep did not find.
#[derive(Default)]
struct SweepMemory {
    failed: std::sync::Mutex<HashMap<String, Instant>>,
}

impl SweepMemory {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Instant>> {
        self.failed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// True when a sweep for `peer_id` failed less than `SWEEP_NEGATIVE_TTL` ago.
    fn recently_failed(&self, peer_id: &str, now: Instant) -> bool {
        self.lock()
            .get(peer_id)
            .is_some_and(|failed_at| now.saturating_duration_since(*failed_at) < SWEEP_NEGATIVE_TTL)
    }

    fn record_failure(&self, peer_id: &str, now: Instant) {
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

    fn clear(&self, peer_id: &str) {
        self.lock().remove(peer_id);
    }
}

/// Addresses to try for a send, best first: the UI hint and the LAN route,
/// then the tailnet route (all as before), and last the unverified source
/// address of an inbound session.
fn send_route_candidates(
    peer: Option<&DiscoveredPeer>,
    hint: Option<&str>,
    is_current_lan: impl Fn(&str) -> bool,
    tailnet_usable: impl Fn(Ipv4Addr) -> bool,
) -> Vec<String> {
    let mut ips = peer.map(DiscoveredPeer::route_ips).unwrap_or_default();
    let inbound = peer.and_then(DiscoveredPeer::inbound_route);
    // Tailnet routes originate only from the platform inventory and
    // successful app probes. An arbitrary UI hint cannot authorize one. A hint
    // that repeats the inbound address (the UI learned it from this backend)
    // gets no priority from being a hint either.
    if let Some(ip) = hint.map(str::trim).filter(|ip| is_current_lan(ip))
        && inbound != Some(ip)
        && !ips.iter().any(|existing| existing == ip)
    {
        ips.insert(0, ip.to_string());
    }
    ips.retain(|ip| {
        if is_current_lan(ip) {
            return true;
        }
        let Ok(ip) = ip.parse() else {
            return false;
        };
        tailscale::is_tailscale_ipv4(ip) && tailnet_usable(ip)
    });
    ips.sort_by_key(|ip| ip.parse().is_ok_and(tailscale::is_tailscale_ipv4));
    // The claim behind this address was never verified: it comes after every
    // route discovery vouches for.
    if let Some(ip) = inbound
        && is_current_lan(ip)
        && !ips.iter().any(|existing| existing == ip)
    {
        ips.push(ip.to_string());
    }
    ips
}

/// Every folder a receive may have written a part file into: the platform
/// default, the configured default and the per-peer folders.
fn receive_roots(settings: &PersistedFolderSettings, data_dir: &Path) -> Vec<PathBuf> {
    let mut roots = vec![transfer::default_receive_root(data_dir)];
    roots.extend(
        std::iter::once(&settings.default_out_folder)
            .chain(settings.peer_folders.values())
            .filter(|folder| !folder.trim().is_empty())
            .map(PathBuf::from),
    );
    roots
}

fn peer_uuid_bytes(peer_id: &str) -> Result<[u8; 16], String> {
    uuid::Uuid::parse_str(peer_id.trim())
        .map(|uuid| *uuid.as_bytes())
        .map_err(|_| format!("Invalid peer ID: {peer_id}"))
}

#[derive(Default, Serialize, Deserialize)]
struct PersistedFolderSettings {
    default_out_folder: String,
    peer_folders: HashMap<String, String>,
    sort_by_date: bool,
}

fn folder_settings_path(data_dir: &Path) -> PathBuf {
    data_dir.join("receive_folders.json")
}

fn load_folder_settings(data_dir: &Path) -> PersistedFolderSettings {
    let settings_path = folder_settings_path(data_dir);
    fs::read_to_string(settings_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<PersistedFolderSettings>(&raw).ok())
        .unwrap_or_default()
}

fn save_folder_settings(
    data_dir: &Path,
    default_out_folder: &str,
    peer_folders: &HashMap<String, String>,
    sort_by_date: bool,
) {
    let _ = fs::create_dir_all(data_dir);
    let settings_path = folder_settings_path(data_dir);
    let payload = PersistedFolderSettings {
        default_out_folder: default_out_folder.to_string(),
        peer_folders: peer_folders.clone(),
        sort_by_date,
    };

    if let Ok(json) = serde_json::to_string_pretty(&payload)
        && let Err(error) = crate::path_utils::write_atomic(&settings_path, json.as_bytes())
    {
        eprintln!("Failed to save receive folder settings: {error}");
    }
}

/// Cancellation tokens for in-flight sends, keyed by frontend message id. The
/// serial distinguishes a retry that reuses an id from the attempt it replaced.
#[derive(Default)]
struct TransferRegistry {
    next_serial: AtomicU64,
    active: std::sync::Mutex<HashMap<String, (u64, CancellationToken)>>,
}

impl TransferRegistry {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, (u64, CancellationToken)>> {
        self.active
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn register(&self, message_id: &str) -> TransferRegistration<'_> {
        let serial = self.next_serial.fetch_add(1, Ordering::Relaxed);
        let token = CancellationToken::new();
        self.lock()
            .insert(message_id.to_string(), (serial, token.clone()));
        TransferRegistration {
            registry: self,
            message_id: message_id.to_string(),
            serial,
            token,
        }
    }

    fn cancel(&self, message_id: &str) -> bool {
        match self.lock().get(message_id) {
            Some((_, token)) if !token.is_cancelled() => {
                token.cancel();
                true
            }
            _ => false,
        }
    }
}

/// Removes its registry entry when the send finishes, however it finishes.
struct TransferRegistration<'a> {
    registry: &'a TransferRegistry,
    message_id: String,
    serial: u64,
    token: CancellationToken,
}

impl Drop for TransferRegistration<'_> {
    fn drop(&mut self) {
        let mut active = self.registry.lock();
        if active
            .get(&self.message_id)
            .is_some_and(|(serial, _)| *serial == self.serial)
        {
            active.remove(&self.message_id);
        }
    }
}

/// Android send-cache staging directories that must not be deleted yet:
/// staged for a send that has not started (`awaiting`), or used by a send in
/// flight. Keys are canonical directory paths.
#[derive(Default)]
pub struct StagedSends {
    state: std::sync::Mutex<StagedState>,
}

#[derive(Default)]
struct StagedState {
    awaiting: HashSet<PathBuf>,
    in_flight: HashMap<PathBuf, usize>,
}

impl StagedSends {
    fn lock(&self) -> std::sync::MutexGuard<'_, StagedState> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// A file was staged in `dir` for a send that has not started yet.
    pub fn mark_staged(&self, dir: PathBuf) {
        self.lock().awaiting.insert(dir);
    }

    /// A send that reads from `dirs` starts; they stay protected until the
    /// returned guard is dropped.
    pub fn begin_send(&self, dirs: Vec<PathBuf>) -> StagedSendGuard<'_> {
        let mut state = self.lock();
        for dir in &dirs {
            state.awaiting.remove(dir);
            *state.in_flight.entry(dir.clone()).or_insert(0) += 1;
        }
        StagedSendGuard {
            registry: self,
            dirs,
        }
    }

    pub fn is_in_flight(&self, dir: &Path) -> bool {
        self.lock().in_flight.contains_key(dir)
    }

    pub fn is_awaiting(&self, dir: &Path) -> bool {
        self.lock().awaiting.contains(dir)
    }

    /// `dir` was deleted; drop any note that a send is still to come.
    pub fn forget(&self, dir: &Path) {
        self.lock().awaiting.remove(dir);
    }
}

/// Releases a send's staging directories when the send ends, however it ends.
pub struct StagedSendGuard<'a> {
    registry: &'a StagedSends,
    dirs: Vec<PathBuf>,
}

impl Drop for StagedSendGuard<'_> {
    fn drop(&mut self) {
        let mut state = self.registry.lock();
        for dir in &self.dirs {
            if let Some(count) = state.in_flight.get_mut(dir) {
                *count -= 1;
                if *count == 0 {
                    state.in_flight.remove(dir);
                }
            }
        }
    }
}

/// One discovery run: its cancellation token and the task driving it.
struct DiscoveryRun {
    cancel: CancellationToken,
    join: JoinHandle<()>,
}

pub struct LanService {
    pub handle: AppHandle,
    run: Mutex<Option<DiscoveryRun>>,
    identity: DeviceIdentity,
    data_dir: PathBuf,
    /// All discovered peers on the LAN, keyed by device UUID
    discovered_peers: Arc<Mutex<HashMap<String, DiscoveredPeer>>>,
    /// Per-peer output folder overrides, keyed by device UUID
    peer_folders: Arc<Mutex<HashMap<String, String>>>,
    /// Global default output folder
    default_out_folder: Arc<Mutex<String>>,
    /// Whether incoming files should be placed into a date-based subfolder
    sort_by_date: Arc<Mutex<bool>>,
    /// Current alias; discovery watches this and re-registers mDNS on change
    alias_tx: watch::Sender<String>,
    /// In-flight sends that `lan_cancel_transfer` can cancel
    transfers: TransferRegistry,
    /// Android staging directories that sends still need
    staged_sends: StagedSends,
    /// Inbound session slots, shared by every discovery run
    sessions: Arc<discovery::SessionLimiter>,
    /// Cancelled when the app quits; drops every inbound session
    shutdown: CancellationToken,
    /// True while the TCP listener is bound
    listening: Arc<AtomicBool>,
    /// Peers a recent /24 sweep did not find
    sweeps: SweepMemory,
    /// The session-only identity warning was logged
    identity_warned: AtomicBool,
}

impl LanService {
    pub fn new(handle: AppHandle, identity: DeviceIdentity, data_dir: PathBuf) -> Self {
        let alias = identity.alias.clone();
        let folder_settings = load_folder_settings(&data_dir);
        #[cfg(any(target_os = "android", target_os = "ios"))]
        tailscale::mobile::init(&data_dir);
        // Part files left behind by a crash, a kill or a power loss. Whatever
        // is written from this instant on belongs to this run and is kept.
        let started = std::time::SystemTime::now();
        let roots = receive_roots(&folder_settings, &data_dir);
        tauri::async_runtime::spawn_blocking(move || {
            let removed = transfer::sweep_stale_part_files(&roots, started);
            if removed > 0 {
                eprintln!("[LAN info] Removed {removed} stale partial receive file(s)");
            }
        });
        Self {
            handle,
            run: Mutex::new(None),
            identity,
            data_dir,
            discovered_peers: Arc::new(Mutex::new(HashMap::new())),
            peer_folders: Arc::new(Mutex::new(folder_settings.peer_folders)),
            default_out_folder: Arc::new(Mutex::new(folder_settings.default_out_folder)),
            sort_by_date: Arc::new(Mutex::new(folder_settings.sort_by_date)),
            alias_tx: watch::Sender::new(alias),
            transfers: TransferRegistry::default(),
            staged_sends: StagedSends::default(),
            sessions: Arc::new(discovery::SessionLimiter::default()),
            shutdown: CancellationToken::new(),
            listening: Arc::new(AtomicBool::new(false)),
            sweeps: SweepMemory::default(),
            identity_warned: AtomicBool::new(false),
        }
    }

    /// True while the transfer listener is bound and accepting.
    pub fn is_listening(&self) -> bool {
        self.listening.load(Ordering::Relaxed)
    }

    /// The app is quitting: drop every inbound session and give them a
    /// bounded moment to finish dropping. A dropped receive deletes its part
    /// file and closes its connection, so the sender sees the failure.
    /// Only the desktop tray has a Quit; a phone's process is simply stopped,
    /// and the startup sweep removes what it leaves behind.
    #[cfg(desktop)]
    pub async fn shutdown(&self, grace: Duration) {
        self.shutdown.cancel();
        let _ = tokio::time::timeout(grace, self.sessions.wait_idle()).await;
    }

    pub fn staged_sends(&self) -> &StagedSends {
        &self.staged_sends
    }

    pub async fn start(&self) -> Result<(), String> {
        let mut run = self.run.lock().await;
        if let Some(active) = run.as_ref()
            && !active.cancel.is_cancelled()
            && !active.join.is_finished()
        {
            return Ok(());
        }
        // Await the previous run before spawning again: its mDNS goodbye is
        // sent and its TCP listener released, so a fresh registration cannot
        // race a zombie daemon (no fixed sleep needed).
        if let Some(previous) = run.take() {
            previous.cancel.cancel();
            let _ = previous.join.await;
        }

        if !self.identity.persisted && !self.identity_warned.swap(true, Ordering::Relaxed) {
            discovery::emit_log(
                &self.handle,
                "warn",
                "The device identity file could not be read or saved; this session uses a \
                 temporary device id",
            );
        }

        // Bind before reporting success. A service that cannot listen is not
        // running, and the caller has to learn that from this call.
        let log_handle = self.handle.clone();
        let listener = discovery::bind_listener(
            SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, TCP_PORT),
            discovery::BIND_ATTEMPTS,
            discovery::BIND_RETRY_DELAY,
            |level, text| discovery::emit_log(&log_handle, level, text),
        )
        .await?;
        self.listening.store(true, Ordering::Relaxed);
        let inbound = discovery::InboundGate {
            listener,
            sessions: self.sessions.clone(),
            shutdown: self.shutdown.clone(),
            listening: self.listening.clone(),
        };

        let cancel = CancellationToken::new();
        let handle = self.handle.clone();
        let identity = self.identity.clone();
        let discovered = self.discovered_peers.clone();
        let receive_routing = discovery::ReceiveRoutingState {
            peer_folders: self.peer_folders.clone(),
            default_out_folder: self.default_out_folder.clone(),
            sort_by_date: self.sort_by_date.clone(),
        };
        let alias_rx = self.alias_tx.subscribe();
        let task_cancel = cancel.clone();

        let join = tokio::spawn(async move {
            discovery::run_discovery(
                handle,
                task_cancel,
                identity,
                discovered,
                receive_routing,
                alias_rx,
                inbound,
            )
            .await;
        });
        *run = Some(DiscoveryRun { cancel, join });

        Ok(())
    }

    pub async fn stop(&self) {
        let mut run = self.run.lock().await;
        if let Some(active) = run.take() {
            active.cancel.cancel();
            let _ = active.join.await;
        }
        let mut peers = self.discovered_peers.lock().await;
        for id in peers.keys() {
            let _ = self
                .handle
                .emit("lan_peer_lost", serde_json::json!({"id": id}));
        }
        peers.clear();
    }

    pub async fn send_text(
        &self,
        peer_id: &str,
        peer_ip_hint: Option<&str>,
        text: &str,
        meta: UnitMeta,
    ) -> Result<SendStatus, String> {
        // Before any connection: an over-long text fails here with a message
        // the user can act on, not mid-send as a framing error.
        transfer::ensure_sendable_text(text, &meta)?;
        let registration = meta.id.as_deref().map(|id| self.transfers.register(id));
        transfer::with_cancel(registration.as_ref().map(|r| &r.token), async {
            let connection = self.resolve_available_peer(peer_id, peer_ip_hint).await?;
            // Route fallback happens before any payload. Once sending starts, an
            // error is ambiguous; automatic retries could deliver duplicates.
            transfer::send_text_on_connection(&connection, text, &meta).await
        })
        .await
    }

    pub async fn send_files(
        &self,
        peer_id: &str,
        peer_ip_hint: Option<&str>,
        paths: &[String],
        meta: UnitMeta,
    ) -> Result<SendStatus, String> {
        peer_uuid_bytes(peer_id)?;
        // Until this send ends, `cleanup_send_cache` must not delete the
        // Android staging directories it reads from.
        let _staged = self
            .staged_sends
            .begin_send(source_directories(paths).await);
        let registration = meta.id.as_deref().map(|id| self.transfers.register(id));
        let sink = ProgressSink {
            handle: Some(&self.handle),
            message_id: meta.id.as_deref(),
            peer_id: Some(peer_id),
        };
        let result = transfer::with_cancel(
            registration.as_ref().map(|r| &r.token),
            transfer::send_files_on_connection(
                paths,
                &meta,
                sink,
                self.resolve_available_peer(peer_id, peer_ip_hint),
            ),
        )
        .await;
        if let Err(error) = &result {
            sink.emit(serde_json::json!({
                "direction": "send",
                "phase": "error",
                "error": error,
            }));
        }
        result
    }

    /// Send an edit/delete/react event. Returns `Unsupported` without sending
    /// anything when the peer does not advertise `chat2`.
    pub async fn send_chat_event(
        &self,
        peer_id: &str,
        peer_ip_hint: Option<&str>,
        event: ChatEvent,
    ) -> Result<SendStatus, String> {
        transfer::ensure_sendable_chat(&event)?;
        // No message id to cancel by and no progress to watch: the whole
        // event is bounded instead, and ends when the app quits.
        let send = async {
            let caps = self.peer_caps(peer_id, peer_ip_hint).await?;
            if !caps.iter().any(|cap| cap == CAP_CHAT) {
                return Ok(SendStatus::Unsupported);
            }
            let connection = self.resolve_available_peer(peer_id, peer_ip_hint).await?;
            transfer::send_chat_on_connection(&connection, event).await
        };
        transfer::with_cancel(Some(&self.shutdown), async {
            tokio::time::timeout(CHAT_EVENT_DEADLINE, send)
                .await
                .map_err(|_| "Timed out sending the chat event".to_string())?
        })
        .await
    }

    /// Cancel an in-flight send started with this message id.
    pub fn cancel_transfer(&self, message_id: &str) -> bool {
        self.transfers.cancel(message_id)
    }

    /// Known capabilities, or one identity probe (cached) for peers found only
    /// by a UUID handshake, e.g. the /24 healer scan or an inbound session.
    async fn peer_caps(&self, peer_id: &str, hint: Option<&str>) -> Result<Vec<String>, String> {
        let expected = normalize_uuid(peer_id).ok_or("Invalid peer UUID")?;
        if let Some(caps) = self
            .discovered_peers
            .lock()
            .await
            .get(&expected)
            .and_then(|peer| peer.known_caps().map(<[String]>::to_vec))
        {
            return Ok(caps);
        }
        let mut ips = self.resolve_peer_ips(&expected, hint).await;
        if ips.is_empty() {
            ips.extend(self.find_peer_on_lan(&expected).await);
        }
        for ip in ips {
            let Ok(info) = transfer::probe_peer_info(&ip, &self.identity.id_bytes()).await else {
                continue;
            };
            if normalize_uuid(&info.id).as_deref() != Some(expected.as_str()) {
                continue;
            }
            let mut peers = self.discovered_peers.lock().await;
            if let Some(peer) = peers.get_mut(&expected) {
                peer.set_caps(info.caps.clone());
                let _ = self.handle.emit("lan_peer_discovered", peer.clone());
            }
            return Ok(info.caps);
        }
        Err(format!(
            "Peer {peer_id} is offline or unreachable on LAN and Tailscale"
        ))
    }

    /// A verified connection to the peer, found within `RESOLVE_PEER_DEADLINE`.
    async fn resolve_available_peer(
        &self,
        peer_id: &str,
        hint: Option<&str>,
    ) -> Result<Arc<transfer::Connection>, String> {
        let expected = normalize_uuid(peer_id).ok_or("Invalid peer UUID")?;
        let connecting = self.connect_to_available_peer(peer_id, &expected, hint);
        let Ok(connection) = tokio::time::timeout(RESOLVE_PEER_DEADLINE, connecting).await else {
            // Out of time, most likely in the sweep: do not start another one
            // for this peer straight away.
            self.sweeps.record_failure(&expected, Instant::now());
            return Err(format!(
                "Peer {peer_id} is offline or unreachable on LAN and Tailscale"
            ));
        };
        let connection = connection?;
        // A peer that advertises `ack` always answers; for it a missing
        // acknowledgement is a failed send (see `transfer::await_ack`).
        if self
            .discovered_peers
            .lock()
            .await
            .get(&expected)
            .and_then(DiscoveredPeer::known_caps)
            .is_some_and(|caps| caps.iter().any(|cap| cap == CAP_ACK))
        {
            connection.mark_ack_capable();
        }
        Ok(connection)
    }

    async fn connect_to_available_peer(
        &self,
        peer_id: &str,
        expected: &str,
        hint: Option<&str>,
    ) -> Result<Arc<transfer::Connection>, String> {
        let expected = expected.to_string();
        let expected_uuid = peer_uuid_bytes(&expected)?;
        let ips = self.resolve_peer_ips(&expected, hint).await;
        for ip in ips {
            let checked_at = std::time::Instant::now();
            if let Ok(connection) =
                transfer::connect_to_peer(&ip, &self.identity.id_bytes(), &expected_uuid).await
            {
                self.remember_peer_ip(&expected, &ip).await;
                return Ok(connection);
            }
            let mut peers = self.discovered_peers.lock().await;
            if let Some(peer) = peers.get_mut(&expected) {
                peer.forget_route_before(&ip, checked_at);
                if peer.ip.is_empty() {
                    peers.remove(&expected);
                    let _ = self
                        .handle
                        .emit("lan_peer_lost", serde_json::json!({"id":expected}));
                } else {
                    let _ = self.handle.emit("lan_peer_discovered", peer.clone());
                }
            }
        }
        let ip = self.find_peer_on_lan(&expected).await.ok_or_else(|| {
            format!("Peer {peer_id} is offline or unreachable on LAN and Tailscale")
        })?;
        transfer::connect_to_peer(&ip, &self.identity.id_bytes(), &expected_uuid).await
    }

    pub async fn set_peer_folder(&self, peer_id: &str, folder: &str) {
        let normalized = normalize_uuid(peer_id).unwrap_or_else(|| peer_id.trim().to_string());
        let mut folders = self.peer_folders.lock().await;
        if folder.is_empty() {
            folders.remove(peer_id);
            folders.remove(&normalized);
        } else {
            folders.insert(normalized, folder.to_string());
        }
        drop(folders);
        self.persist_folder_settings().await;
    }

    pub async fn set_default_folder(&self, folder: &str) {
        *self.default_out_folder.lock().await = folder.to_string();
        self.persist_folder_settings().await;
    }

    pub async fn set_sort_by_date(&self, enabled: bool) {
        *self.sort_by_date.lock().await = enabled;
        self.persist_folder_settings().await;
    }

    pub async fn get_folder_settings(&self) -> (String, HashMap<String, String>, bool) {
        let default_out_folder = self.default_out_folder.lock().await.clone();
        let peer_folders = self.peer_folders.lock().await.clone();
        let sort_by_date = *self.sort_by_date.lock().await;
        (default_out_folder, peer_folders, sort_by_date)
    }

    /// Apply a sanitized, size-capped alias, persist it, and notify the
    /// running discovery loop so it re-registers mDNS with the new name.
    /// Returns the alias that was actually applied.
    pub async fn set_alias(&self, new_alias: &str) -> String {
        let sanitized = identity::sanitize_alias(new_alias);
        if sanitized.is_empty() {
            return self.alias_tx.borrow().clone();
        }
        let alias_file = self.data_dir.join("device_alias.txt");
        let contents = sanitized.clone();
        // File I/O (with an fsync) belongs on the blocking pool.
        let _ = tokio::task::spawn_blocking(move || {
            crate::path_utils::write_atomic(&alias_file, contents.as_bytes())
        })
        .await;
        self.alias_tx.send_replace(sanitized.clone());
        sanitized
    }

    pub async fn get_identity(&self) -> DeviceIdentity {
        let mut identity = self.identity.clone();
        identity.alias = self.alias_tx.borrow().clone();
        identity
    }

    async fn resolve_peer_ips(&self, peer_id: &str, peer_ip_hint: Option<&str>) -> Vec<String> {
        let normalized = normalize_uuid(peer_id).unwrap_or_else(|| peer_id.to_string());
        let peers = self.discovered_peers.lock().await;
        send_route_candidates(
            peers.get(&normalized),
            peer_ip_hint,
            discovery::is_current_lan_peer_ip,
            |ip| {
                #[cfg(target_os = "windows")]
                {
                    windows_tailnet::binding_for(ip).is_some()
                }
                #[cfg(not(target_os = "windows"))]
                {
                    let _ = ip;
                    true
                }
            },
        )
    }

    async fn remember_peer_ip(&self, peer_id: &str, ip: &str) {
        let normalized = normalize_uuid(peer_id).unwrap_or_else(|| peer_id.to_string());
        let mut peers = self.discovered_peers.lock().await;
        #[cfg(target_os = "windows")]
        if ip.parse().is_ok_and(|ip| {
            tailscale::is_tailscale_ipv4(ip) && windows_tailnet::binding_for(ip).is_none()
        }) {
            return;
        }
        if let Some(peer) = peers.get_mut(&normalized) {
            peer.observe_route(ip);
            let _ = self.handle.emit("lan_peer_discovered", peer.clone());
        }
    }

    async fn find_peer_on_lan(&self, peer_id: &str) -> Option<String> {
        let target_id = normalize_uuid(peer_id).unwrap_or_else(|| peer_id.trim().to_string());
        let target_label: String = target_id.chars().take(8).collect();
        // A sweep that just failed for this peer will fail again; the periodic
        // scan and mDNS report the peer when it is back.
        if self.sweeps.recently_failed(&target_id, Instant::now()) {
            return None;
        }
        let local_ip = discovery::get_local_ipv4()?;
        // Empty on a public network, which is never swept.
        let mut candidates = discovery::same_lan_probe_ips(local_ip).into_iter();
        if candidates.len() == 0 {
            return None;
        }
        let my_uuid = self.identity.id_bytes();
        let [a, b, c, _] = local_ip.octets();
        let mut probes = JoinSet::new();

        let _ = self.handle.emit(
            "lan_log",
            serde_json::json!({
                "level": "info",
                "text": format!("Scanning {}.{}.{}.0/24 for {}", a, b, c, target_label.as_str()),
            }),
        );

        loop {
            while probes.len() < 16 {
                let Some(ip) = candidates.next() else {
                    break;
                };
                let ip = ip.to_string();
                let uuid = my_uuid;
                probes.spawn(async move {
                    transfer::probe_peer_id(&ip, &uuid)
                        .await
                        .ok()
                        .map(|found_id| (found_id, ip))
                });
            }
            let Some(result) = probes.join_next().await else {
                break;
            };
            let Ok(Some((found_id, ip))) = result else {
                continue;
            };
            let found_id = normalize_uuid(&found_id).unwrap_or(found_id);
            if found_id == target_id {
                self.sweeps.clear(&target_id);
                self.remember_peer_ip(&target_id, &ip).await;
                let _ = self.handle.emit(
                    "lan_log",
                    serde_json::json!({
                        "level": "success",
                        "text": format!("Recovered peer {} at {}", target_label.as_str(), ip),
                    }),
                );
                return Some(ip);
            }
        }

        self.sweeps.record_failure(&target_id, Instant::now());
        None
    }

    async fn persist_folder_settings(&self) {
        let default_out_folder = self.default_out_folder.lock().await.clone();
        let peer_folders = self.peer_folders.lock().await.clone();
        let sort_by_date = *self.sort_by_date.lock().await;
        let data_dir = self.data_dir.clone();
        // File I/O (with an fsync) belongs on the blocking pool.
        let _ = tokio::task::spawn_blocking(move || {
            save_folder_settings(&data_dir, &default_out_folder, &peer_folders, sort_by_date);
        })
        .await;
    }
}

/// Canonical parent directories of the files a send reads.
async fn source_directories(paths: &[String]) -> Vec<PathBuf> {
    let mut parents: Vec<&Path> = Vec::new();
    for path in paths {
        if let Some(parent) = Path::new(path).parent()
            && !parents.contains(&parent)
        {
            parents.push(parent);
        }
    }
    let mut directories = Vec::new();
    for parent in parents {
        if let Ok(directory) = tokio::fs::canonicalize(parent).await
            && !directories.contains(&directory)
        {
            directories.push(directory);
        }
    }
    directories
}

pub struct LanState {
    pub service: LanService,
}

impl LanState {
    pub fn new(handle: AppHandle, identity: DeviceIdentity, data_dir: PathBuf) -> Self {
        Self {
            service: LanService::new(handle, identity, data_dir),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        PersistedFolderSettings, SWEEP_MEMORY_LIMIT, SWEEP_NEGATIVE_TTL, StagedSends, SweepMemory,
        TransferRegistry, load_folder_settings, receive_roots, save_folder_settings,
        send_route_candidates,
    };
    use crate::lan::discovery::DiscoveredPeer;
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    const PEER: &str = "550e8400-e29b-41d4-a716-446655440000";

    fn candidates(peer: Option<&DiscoveredPeer>, hint: Option<&str>) -> Vec<String> {
        send_route_candidates(peer, hint, |ip| ip.starts_with("192.168.1."), |_| true)
    }

    #[test]
    fn inbound_address_is_the_last_route_tried_even_when_the_ui_hints_at_it() {
        // Verified on the LAN and on the tailnet; then some host on the LAN
        // opens a session claiming this peer's id.
        let mut peer = DiscoveredPeer::new(
            PEER.into(),
            "Colleague".into(),
            "desktop".into(),
            "192.168.1.2".into(),
        );
        peer.observe_route("100.100.1.2");
        peer.observe_inbound("192.168.1.66");
        assert_eq!(
            candidates(Some(&peer), None),
            ["192.168.1.2", "100.100.1.2", "192.168.1.66"]
        );
        // The UI may have learned that address from an earlier event: as a
        // hint it still must not jump the queue.
        assert_eq!(
            candidates(Some(&peer), Some("192.168.1.66")),
            ["192.168.1.2", "100.100.1.2", "192.168.1.66"]
        );
        // An ordinary hint keeps its place in front, as before.
        assert_eq!(
            candidates(Some(&peer), Some(" 192.168.1.9 ")),
            ["192.168.1.9", "192.168.1.2", "100.100.1.2", "192.168.1.66"]
        );
        // Off-LAN addresses are never candidates, whatever their source.
        peer.observe_inbound("10.9.9.9");
        assert_eq!(
            candidates(Some(&peer), Some("10.1.1.1")),
            ["192.168.1.2", "100.100.1.2"]
        );

        // Known only from an inbound session: that address is all there is.
        let mut peers = HashMap::new();
        let (stranger, _) =
            crate::lan::discovery::register_inbound_peer(&mut peers, PEER, "192.168.1.66");
        assert_eq!(candidates(Some(&stranger), None), ["192.168.1.66"]);
        assert_eq!(
            candidates(Some(&stranger), Some("192.168.1.66")),
            ["192.168.1.66"]
        );
        assert_eq!(candidates(None, Some("192.168.1.9")), ["192.168.1.9"]);
        assert!(candidates(None, None).is_empty());
    }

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
    fn staged_send_directories_are_protected_until_every_send_using_them_ends() {
        let registry = StagedSends::default();
        let dir = PathBuf::from("/cache/send_cache/a");
        registry.mark_staged(dir.clone());
        assert!(registry.is_awaiting(&dir) && !registry.is_in_flight(&dir));
        let first = registry.begin_send(vec![dir.clone()]);
        let second = registry.begin_send(vec![dir.clone()]);
        assert!(registry.is_in_flight(&dir) && !registry.is_awaiting(&dir));
        drop(first);
        assert!(
            registry.is_in_flight(&dir),
            "the second send still reads it"
        );
        drop(second);
        assert!(!registry.is_in_flight(&dir));
    }

    #[test]
    fn every_configured_receive_folder_is_swept_for_part_files() {
        let data_dir = std::env::temp_dir().join("landrop-roots-test");
        let settings = PersistedFolderSettings {
            default_out_folder: "D:\\Inbox".into(),
            peer_folders: HashMap::from([
                ("peer-a".to_string(), "E:\\FromA".to_string()),
                ("peer-b".to_string(), "  ".to_string()),
            ]),
            sort_by_date: true,
        };
        let roots = receive_roots(&settings, &data_dir);
        assert_eq!(roots.len(), 3, "{roots:?}");
        assert_eq!(
            roots[0],
            crate::lan::transfer::default_receive_root(&data_dir)
        );
        assert!(roots.contains(&PathBuf::from("D:\\Inbox")));
        assert!(roots.contains(&PathBuf::from("E:\\FromA")));
        // Nothing configured: the platform default only.
        assert_eq!(
            receive_roots(&PersistedFolderSettings::default(), &data_dir).len(),
            1
        );
    }

    #[test]
    fn transfer_registry_cancels_once_and_forgets_finished_sends() {
        let registry = TransferRegistry::default();
        assert!(!registry.cancel("m1"), "unknown id");
        let first = registry.register("m1");
        assert!(registry.cancel("m1"));
        assert!(first.token.is_cancelled());
        assert!(!registry.cancel("m1"), "already cancelled");
        // A retry reusing the id replaces the entry; dropping the old
        // registration must not remove the new one.
        let retry = registry.register("m1");
        drop(first);
        assert!(registry.cancel("m1"));
        assert!(retry.token.is_cancelled());
        drop(retry);
        assert!(registry.lock().is_empty());
    }

    #[test]
    fn folder_settings_round_trip() {
        let temp_dir = std::env::temp_dir().join(format!("landrop-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir).expect("create temp dir");

        let mut peer_folders = HashMap::new();
        peer_folders.insert("peer-a".to_string(), "C:\\Transfers\\PeerA".to_string());
        peer_folders.insert("peer-b".to_string(), "D:\\Inbox\\PeerB".to_string());

        save_folder_settings(&temp_dir, "C:\\Transfers", &peer_folders, true);
        let loaded = load_folder_settings(&temp_dir);

        assert_eq!(loaded.default_out_folder, "C:\\Transfers");
        assert_eq!(loaded.peer_folders, peer_folders);
        assert!(loaded.sort_by_date);

        let _ = std::fs::remove_dir_all(temp_dir);
    }
}
