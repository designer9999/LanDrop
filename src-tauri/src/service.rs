//! `LanService`: the lifecycle of discovery and the send entry points.

use std::collections::HashMap;
use std::future::Future;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use tauri::AppHandle;
use tokio::sync::{Mutex, watch};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::discovery::registry::PeerRegistry;
use crate::discovery::resolve::{RouteResolver, peer_uuid_bytes};
use crate::error::AppError;
use crate::events::{self, LogLevel};
use crate::identity::{self, DeviceIdentity};
use crate::media::store::StagedSends;
use crate::receive::part_file::sweep_stale_part_files;
use crate::receive::routing::default_receive_root;
use crate::session::SessionLimiter;
use crate::session::inbound;
use crate::session::outbound::{self, SendStatus, UnitMeta};
use crate::session::progress::{ProgressSink, SendProgress, TransferEvents};
use crate::session::queue::SendQueue;
use crate::settings::{ReceiveSettings, ReceiveSettingsStore};
use crate::wire::conn::Connection;
use crate::wire::frame::{CAP_CHAT, ChatEvent, TCP_PORT};

/// Upper bound for an edit, delete or reaction, from command to
/// acknowledgement. These have no cancel button and no progress display.
const CHAT_EVENT_DEADLINE: Duration = Duration::from_secs(30);
/// How long Quit waits for cancelled receives to delete their part files.
#[cfg(desktop)]
pub(crate) const QUIT_CLEANUP_GRACE: Duration = Duration::from_secs(2);

/// Every folder a receive may have written a part file into: the platform
/// default, the configured default and the per-peer folders.
fn receive_roots(settings: &ReceiveSettings, data_dir: &Path) -> Vec<PathBuf> {
    // Voice notes are received into their own folder.
    let mut roots = vec![
        default_receive_root(data_dir),
        crate::media::voice::voice_directory(data_dir),
    ];
    roots.extend(
        std::iter::once(&settings.default_out_folder)
            .chain(settings.peer_folders.values())
            .filter(|folder| !folder.trim().is_empty())
            .map(PathBuf::from),
    );
    roots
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

/// One discovery run: its cancellation token and the task driving it.
struct DiscoveryRun {
    cancel: CancellationToken,
    join: JoinHandle<()>,
}

pub(crate) struct LanService {
    handle: AppHandle,
    run: Mutex<Option<DiscoveryRun>>,
    identity: DeviceIdentity,
    data_dir: PathBuf,
    /// All discovered peers, keyed by device UUID
    registry: PeerRegistry,
    /// Finds a working route to a peer for each send
    routes: RouteResolver,
    /// Where received files go; shared with every inbound session
    settings: ReceiveSettingsStore,
    /// Current alias; discovery watches this and re-registers mDNS on change
    alias_tx: watch::Sender<String>,
    /// In-flight sends that `lan_cancel_transfer` can cancel
    transfers: TransferRegistry,
    /// File batches waiting for, or holding, one of a peer's send slots
    queue: SendQueue,
    /// Android staging directories that sends still need
    staged_sends: StagedSends,
    /// Inbound session slots, shared by every discovery run
    sessions: Arc<SessionLimiter>,
    /// Cancelled when the app quits; drops every inbound session
    shutdown: CancellationToken,
    /// True while the TCP listener is bound
    listening: Arc<AtomicBool>,
    /// The session-only identity warning was logged
    identity_warned: AtomicBool,
}

impl LanService {
    pub(crate) fn new(handle: AppHandle, identity: DeviceIdentity, data_dir: PathBuf) -> Self {
        let alias = identity.alias.clone();
        let folder_settings = ReceiveSettings::load(&data_dir);
        #[cfg(any(target_os = "android", target_os = "ios"))]
        crate::discovery::tailnet::mobile::init(&data_dir);
        // Part files left behind by a crash, a kill or a power loss. Whatever
        // is written from this instant on belongs to this run and is kept.
        let started = std::time::SystemTime::now();
        let roots = receive_roots(&folder_settings, &data_dir);
        tauri::async_runtime::spawn_blocking(move || {
            let removed = sweep_stale_part_files(&roots, started);
            if removed > 0 {
                tracing::info!(removed, "removed stale partial receive files");
            }
        });
        let settings = ReceiveSettingsStore::new(&data_dir, folder_settings);
        let registry = PeerRegistry::new(handle.clone());
        let routes = RouteResolver::new(handle.clone(), registry.clone(), identity.id_bytes());
        Self {
            handle,
            run: Mutex::new(None),
            identity,
            data_dir,
            registry,
            routes,
            settings,
            alias_tx: watch::Sender::new(alias),
            transfers: TransferRegistry::default(),
            queue: SendQueue::default(),
            staged_sends: StagedSends::default(),
            sessions: Arc::new(SessionLimiter::default()),
            shutdown: CancellationToken::new(),
            listening: Arc::new(AtomicBool::new(false)),
            identity_warned: AtomicBool::new(false),
        }
    }

    /// True while the transfer listener is bound and accepting.
    pub(crate) fn is_listening(&self) -> bool {
        self.listening.load(Ordering::Relaxed)
    }

    /// The app is quitting: drop every inbound session and give them a
    /// bounded moment to finish dropping. A dropped receive deletes its part
    /// file and closes its connection, so the sender sees the failure.
    /// Only the desktop tray has a Quit; a phone's process is simply stopped,
    /// and the startup sweep removes what it leaves behind.
    #[cfg(desktop)]
    pub(crate) async fn shutdown(&self, grace: Duration) {
        self.shutdown.cancel();
        if tokio::time::timeout(grace, self.sessions.wait_idle())
            .await
            .is_err()
        {
            // Whatever they leave behind, the next startup sweep removes.
            tracing::warn!(
                ?grace,
                "inbound sessions were still ending when the quit grace ran out"
            );
        }
    }

    pub(crate) fn staged_sends(&self) -> &StagedSends {
        &self.staged_sends
    }

    pub(crate) async fn start(&self) -> Result<(), AppError> {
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
            crate::logging::warn_on_err(previous.join.await, "wait for the previous discovery run");
        }

        if !self.identity.persisted && !self.identity_warned.swap(true, Ordering::Relaxed) {
            events::lan_log(
                &self.handle,
                LogLevel::Warn,
                "The device identity file could not be read or saved; this session uses a \
                 temporary device id",
            );
        }

        // Bind before reporting success. A service that cannot listen is not
        // running, and the caller has to learn that from this call.
        let log_handle = self.handle.clone();
        let listener = inbound::bind_listener(
            SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, TCP_PORT),
            inbound::BIND_ATTEMPTS,
            inbound::BIND_RETRY_DELAY,
            |level, text| events::lan_log(&log_handle, level, text),
        )
        .await?;
        self.listening.store(true, Ordering::Relaxed);
        let inbound = inbound::InboundGate {
            listener,
            sessions: self.sessions.clone(),
            shutdown: self.shutdown.clone(),
            listening: self.listening.clone(),
        };

        let cancel = CancellationToken::new();
        let handle = self.handle.clone();
        let identity = self.identity.clone();
        let registry = self.registry.clone();
        let settings = self.settings.clone();
        let alias_rx = self.alias_tx.subscribe();
        let task_cancel = cancel.clone();

        let join = tokio::spawn(async move {
            crate::discovery::run_discovery(
                handle,
                task_cancel,
                identity,
                registry,
                settings,
                alias_rx,
                inbound,
            )
            .await;
        });
        *run = Some(DiscoveryRun { cancel, join });

        Ok(())
    }

    pub(crate) async fn stop(&self) {
        let mut run = self.run.lock().await;
        if let Some(active) = run.take() {
            active.cancel.cancel();
            crate::logging::warn_on_err(active.join.await, "wait for the discovery run to stop");
        }
        self.registry.clear().await;
    }

    pub(crate) async fn send_text(
        &self,
        peer_id: &str,
        peer_ip_hint: Option<&str>,
        text: &str,
        meta: UnitMeta,
    ) -> Result<SendStatus, AppError> {
        // Before any connection: an over-long text fails here with a message
        // the user can act on, not mid-send as a framing error.
        outbound::ensure_sendable_text(text, &meta)?;
        let registration = meta.id.as_deref().map(|id| self.transfers.register(id));
        outbound::with_cancel(registration.as_ref().map(|r| &r.token), async {
            let mut connection = self
                .routes
                .resolve_available_peer(peer_id, peer_ip_hint)
                .await?;
            // Route fallback happens before any payload. Once sending starts, an
            // error is ambiguous; automatic retries could deliver duplicates.
            outbound::send_text_on_connection(&mut connection, text, &meta).await
        })
        .await
    }

    pub(crate) async fn send_files(
        &self,
        peer_id: &str,
        peer_ip_hint: Option<&str>,
        paths: &[String],
        meta: UnitMeta,
    ) -> Result<SendStatus, AppError> {
        peer_uuid_bytes(peer_id)?;
        // Until this send ends, `cleanup_send_cache` must not delete the
        // Android staging directories it reads from.
        let _staged = self
            .staged_sends
            .begin_send(source_directories(paths).await);
        send_batch(
            BatchSend {
                queue: &self.queue,
                transfers: &self.transfers,
                events: &self.handle,
            },
            peer_id,
            paths,
            &meta,
            self.routes.resolve_available_peer(peer_id, peer_ip_hint),
        )
        .await
    }

    /// Send an edit/delete/react event. Returns `Unsupported` without sending
    /// anything when the peer does not advertise `chat2`.
    pub(crate) async fn send_chat_event(
        &self,
        peer_id: &str,
        peer_ip_hint: Option<&str>,
        event: ChatEvent,
    ) -> Result<SendStatus, AppError> {
        outbound::ensure_sendable_chat(&event)?;
        // No message id to cancel by and no progress to watch: the whole
        // event is bounded instead, and ends when the app quits.
        let send = async {
            let caps = self.routes.peer_caps(peer_id, peer_ip_hint).await?;
            if !caps.iter().any(|cap| cap == CAP_CHAT) {
                return Ok(SendStatus::Unsupported);
            }
            let mut connection = self
                .routes
                .resolve_available_peer(peer_id, peer_ip_hint)
                .await?;
            outbound::send_chat_on_connection(&mut connection, event).await
        };
        outbound::with_cancel(Some(&self.shutdown), async {
            tokio::time::timeout(CHAT_EVENT_DEADLINE, send)
                .await
                .map_err(|_| AppError::timeout("Timed out sending the chat event"))?
        })
        .await
    }

    /// Cancel an in-flight send started with this message id.
    pub(crate) fn cancel_transfer(&self, message_id: &str) -> bool {
        self.transfers.cancel(message_id)
    }

    pub(crate) async fn set_peer_folder(&self, peer_id: &str, folder: &str) {
        self.settings
            .update(|settings| settings.set_peer_folder(peer_id, folder))
            .await;
    }

    pub(crate) async fn set_default_folder(&self, folder: &str) {
        self.settings
            .update(|settings| settings.default_out_folder = folder.to_string())
            .await;
    }

    pub(crate) async fn set_sort_by_date(&self, enabled: bool) {
        self.settings
            .update(|settings| settings.sort_by_date = enabled)
            .await;
    }

    pub(crate) async fn receive_settings(&self) -> ReceiveSettings {
        self.settings.snapshot().await
    }

    /// Apply a sanitized, size-capped alias, persist it, and notify the
    /// running discovery loop so it re-registers mDNS with the new name.
    /// Returns the alias that was actually applied.
    pub(crate) async fn set_alias(&self, new_alias: &str) -> String {
        let sanitized = identity::sanitize_alias(new_alias);
        if sanitized.is_empty() {
            return self.alias_tx.borrow().clone();
        }
        let alias_file = self.data_dir.join("device_alias.txt");
        let contents = sanitized.clone();
        // File I/O (with an fsync) belongs on the blocking pool.
        let saved = tokio::task::spawn_blocking(move || {
            crate::platform::paths::write_atomic(&alias_file, contents.as_bytes())
        })
        .await;
        // The alias applies to this session either way.
        match saved {
            Ok(Ok(())) => {}
            Ok(Err(error)) => tracing::error!(%error, "the device alias was not saved"),
            Err(error) => tracing::error!(%error, "saving the device alias did not finish"),
        }
        self.alias_tx.send_replace(sanitized.clone());
        sanitized
    }

    pub(crate) async fn get_identity(&self) -> DeviceIdentity {
        let mut identity = self.identity.clone();
        identity.alias = self.alias_tx.borrow().clone();
        identity
    }
}

/// What a file batch is sent with: the queue it waits in, the registry that
/// cancels it by message id, and where it reports.
struct BatchSend<'a> {
    queue: &'a SendQueue,
    transfers: &'a TransferRegistry,
    events: &'a dyn TransferEvents,
}

/// Send one file batch. It waits in the peer's queue first, and while it
/// waits it opens no connection and reports no progress; it can be cancelled
/// by its message id there as anywhere. Every outcome ends its progress with
/// exactly one terminal event.
async fn send_batch<F>(
    with: BatchSend<'_>,
    peer_id: &str,
    paths: &[String],
    meta: &UnitMeta,
    connect: F,
) -> Result<SendStatus, AppError>
where
    F: Future<Output = Result<Connection, AppError>>,
{
    let registration = meta.id.as_deref().map(|id| with.transfers.register(id));
    let mut progress = SendProgress::new(ProgressSink {
        events: Some(with.events),
        message_id: meta.id.as_deref(),
        peer_id: Some(peer_id),
    });
    let result = outbound::with_cancel(registration.as_ref().map(|r| &r.token), async {
        let _slot = with.queue.acquire(peer_id).await;
        outbound::send_files_on_connection(paths, meta, &mut progress, connect).await
    })
    .await;
    progress.finish(&result);
    result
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

#[cfg(test)]
mod tests {
    use super::{BatchSend, TransferRegistry, receive_roots, send_batch};
    use crate::error::AppError;
    use crate::receive::files::receive_batch;
    use crate::session::ack::send_ack;
    use crate::session::outbound::SendStatus;
    use crate::session::queue::{MAX_BATCHES_PER_PEER, SendQueue};
    use crate::settings::ReceiveSettings;
    use crate::test_support::{RecordedProgress, test_directory, v2_meta};
    use crate::wire::conn::{Connection, connect_at};
    use crate::wire::frame::Message;
    use std::collections::HashMap;
    use std::net::Ipv4Addr;
    use std::path::PathBuf;
    use std::time::Duration;
    use tokio::net::TcpListener;
    use tokio::time::timeout;

    const PEER: &str = "550e8400-e29b-41d4-a716-446655440000";

    /// A source file, and a queue whose slots to `PEER` are all taken.
    async fn full_queue(label: &str) -> (PathBuf, Vec<String>, SendQueue) {
        let source = test_directory(label);
        std::fs::create_dir_all(&source).unwrap();
        let file = source.join("photo.jpg");
        std::fs::write(&file, b"not really a jpeg").unwrap();
        (
            source,
            vec![file.to_string_lossy().into_owned()],
            SendQueue::default(),
        )
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_batch_waiting_its_turn_opens_no_connection_and_reports_no_progress() {
        let (source, paths, queue) = full_queue("queue-wait").await;
        let mut running = Vec::new();
        for _ in 0..MAX_BATCHES_PER_PEER {
            running.push(queue.acquire(PEER).await);
        }
        let destination = test_directory("queue-wait-destination");
        std::fs::create_dir_all(&destination).unwrap();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let transfers = TransferRegistry::default();
        let recorded = RecordedProgress::default();
        let meta = v2_meta("m-queued");
        let send = send_batch(
            BatchSend {
                queue: &queue,
                transfers: &transfers,
                events: &recorded,
            },
            PEER,
            &paths,
            &meta,
            connect_at(address, &[1; 16], &[2; 16]),
        );
        tokio::pin!(send);

        // Waiting: nothing connects, nothing is reported.
        tokio::select! {
            biased;
            outcome = &mut send => panic!("the batch did not wait: {outcome:?}"),
            accepted = timeout(Duration::from_millis(200), listener.accept()) => {
                assert!(accepted.is_err(), "the batch connected while it waited");
            }
        }
        assert!(recorded.phases().is_empty(), "{:?}", recorded.events());

        // Its turn: it connects, sends and reports from `start` to `done`.
        drop(running.pop());
        let receiver = async {
            let (stream, _) = listener.accept().await.unwrap();
            let (mut connection, _) = Connection::from_incoming(stream, &[2; 16]).await.unwrap();
            let Some(Message::Batch { count, .. }) = connection.recv_message().await.unwrap()
            else {
                panic!("expected a batch");
            };
            receive_batch(&mut connection, count, destination.to_str().unwrap(), false)
                .await
                .unwrap();
            send_ack(&mut connection, "m-queued", Ok(())).await.unwrap();
        };
        let (status, ()) = tokio::join!(send, receiver);
        assert_eq!(status.unwrap(), SendStatus::Delivered);
        let phases = recorded.phases();
        assert_eq!(phases.first().map(String::as_str), Some("start"));
        assert_eq!(phases.last().map(String::as_str), Some("done"));
        std::fs::remove_dir_all(source).unwrap();
        std::fs::remove_dir_all(destination).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_batch_waiting_its_turn_is_cancelled_by_its_message_id() {
        let (source, paths, queue) = full_queue("queue-cancel").await;
        let mut running = Vec::new();
        for _ in 0..MAX_BATCHES_PER_PEER {
            running.push(queue.acquire(PEER).await);
        }
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let transfers = TransferRegistry::default();
        let recorded = RecordedProgress::default();
        let meta = v2_meta("m-queued");
        let send = send_batch(
            BatchSend {
                queue: &queue,
                transfers: &transfers,
                events: &recorded,
            },
            PEER,
            &paths,
            &meta,
            connect_at(address, &[1; 16], &[2; 16]),
        );
        tokio::pin!(send);
        assert!(
            timeout(Duration::from_millis(100), &mut send)
                .await
                .is_err()
        );

        assert!(
            transfers.cancel("m-queued"),
            "a waiting batch is cancellable"
        );
        let error = send.await.unwrap_err();
        assert!(matches!(error, AppError::Cancelled), "{error:?}");
        // The frontend compares the rejection against this exact text.
        assert_eq!(error.to_string(), "cancelled");
        // Its progress ends without ever having claimed to transfer.
        assert_eq!(recorded.phases(), ["error"]);
        assert_eq!(recorded.events()[0]["error"], "cancelled");
        assert!(
            timeout(Duration::from_millis(50), listener.accept())
                .await
                .is_err()
        );
        std::fs::remove_dir_all(source).unwrap();
    }

    #[test]
    fn every_configured_receive_folder_is_swept_for_part_files() {
        let data_dir = std::env::temp_dir().join("landrop-roots-test");
        let settings = ReceiveSettings {
            default_out_folder: "D:\\Inbox".into(),
            peer_folders: HashMap::from([
                ("peer-a".to_string(), "E:\\FromA".to_string()),
                ("peer-b".to_string(), "  ".to_string()),
            ]),
            sort_by_date: true,
        };
        let roots = receive_roots(&settings, &data_dir);
        assert_eq!(roots.len(), 4, "{roots:?}");
        assert_eq!(
            roots[0],
            crate::receive::routing::default_receive_root(&data_dir)
        );
        // Received voice notes are written to their own folder.
        assert!(roots.contains(&crate::media::voice::voice_directory(&data_dir)));
        assert!(roots.contains(&PathBuf::from("D:\\Inbox")));
        assert!(roots.contains(&PathBuf::from("E:\\FromA")));
        // Nothing configured: the platform default and the voice-note folder.
        assert_eq!(
            receive_roots(&ReceiveSettings::default(), &data_dir).len(),
            2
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
}
