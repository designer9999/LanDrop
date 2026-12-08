use serde::Serialize;
use std::future::Future;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::sync::Mutex;
use tokio::time;
use tokio_util::sync::CancellationToken;
use walkdir::WalkDir;

use super::protocol::{CHUNK_SIZE, ChatEvent, Message, TCP_PORT, parse_caps};

use crate::error::AppError;
use crate::events::{
    self, LogLevel, ReceiveCounters, SendCounters, TransferPhase, TransferProgress,
};
use crate::path_utils::sanitize_relative_path;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const CONTROL_IO_TIMEOUT: Duration = Duration::from_secs(30);
const FILE_IDLE_TIMEOUT: Duration = Duration::from_secs(120);
/// How long a sender waits after `done` for the receiver's `ack`.
const ACK_TIMEOUT: Duration = Duration::from_secs(5);
/// The same wait after a file batch sent to a peer that advertises `ack`. Such
/// a peer acknowledges only after its last file is on disk, and it may still
/// be flushing megabytes of buffered data to slow storage when the sender has
/// finished writing; a timeout here is reported as a failure, so it gets the
/// receiver's full control-frame budget.
const BATCH_ACK_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_CONTROL_FRAME_BYTES: usize = 1024 * 1024;
const MAX_TEXT_BYTES: usize = 1024 * 1024;
const MAX_TRANSFER_PATH_BYTES: usize = 4096;
const MAX_BATCH_FILES: u32 = 100_000;
const MAX_MESSAGE_ID_BYTES: usize = 128;
const MAX_CHAT_KIND_BYTES: usize = 32;
const MAX_EMOJI_BYTES: usize = 64;
const MAX_ACK_ERROR_BYTES: usize = 1024;
/// Wire bounds for identity capabilities; stored lists are further trimmed
/// by `parse_caps`.
const MAX_WIRE_CAPS: usize = 64;
const MAX_WIRE_CAP_BYTES: usize = 64;
const DISK_SPACE_RESERVE_BYTES: u64 = 10_000_000;
const PART_FILE_CREATE_ATTEMPTS: usize = 16;
const RECEIVE_WRITE_BUFFER_BYTES: usize = 1024 * 1024;

/// A file body must make progress: in every window of this length at least
/// `MIN_FILE_BYTES_PER_WINDOW` must arrive, or the file must complete. A read
/// timeout alone lets a sender hold a session slot for ever by sending one
/// byte just inside it. 64 KiB per 30 s is about 2 KiB/s (17 kbit/s), far
/// below any working LAN, Wi-Fi or relayed Tailscale link, so only a stalled
/// or deliberately dripping stream is dropped; a silent one is dropped after
/// one window instead of the 120 s read timeout used before.
const FILE_PROGRESS_WINDOW: Duration = Duration::from_secs(30);
const MIN_FILE_BYTES_PER_WINDOW: u64 = 64 * 1024;

/// Most entries a `lan_files_received` event lists; the rest are only counted
/// (`file_count`). A batch may hold 100,000 files with 4 KiB names; listing
/// them all would put hundreds of megabytes into one event.
pub(crate) const MAX_EVENT_FILES: usize = 200;

/// Files finalized by one receive.
#[derive(Default)]
pub(crate) struct ReceivedFiles {
    listed: Vec<(String, String, u64)>,
    total: u32,
}

impl ReceivedFiles {
    pub(crate) fn push(&mut self, name: String, path: String, size: u64) {
        self.total = self.total.saturating_add(1);
        if self.listed.len() < MAX_EVENT_FILES {
            self.listed.push((name, path, size));
        }
    }

    /// `(name, path, size)` of the files to list.
    pub(crate) fn listed(&self) -> &[(String, String, u64)] {
        &self.listed
    }

    /// Number of files written, listed or not.
    pub(crate) fn total(&self) -> u32 {
        self.total
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.total == 0
    }
}

/// Minimum-progress rule for one file body.
struct StallDetector {
    window_start: time::Instant,
    window_bytes: u64,
}

impl StallDetector {
    fn new(now: time::Instant) -> Self {
        Self {
            window_start: now,
            window_bytes: 0,
        }
    }

    /// When the current window ends; no read waits past it.
    fn deadline(&self) -> time::Instant {
        self.window_start + FILE_PROGRESS_WINDOW
    }

    fn add(&mut self, bytes: u64) {
        self.window_bytes = self.window_bytes.saturating_add(bytes);
    }

    /// Close the window if it has ended: an error when too little arrived in
    /// it, otherwise a fresh window starting at `now`.
    fn check(&mut self, now: time::Instant) -> Result<(), AppError> {
        if now < self.deadline() {
            return Ok(());
        }
        if self.window_bytes < MIN_FILE_BYTES_PER_WINDOW {
            return Err(AppError::timeout(format!(
                "File transfer stalled: {} bytes in {} s",
                self.window_bytes,
                FILE_PROGRESS_WINDOW.as_secs()
            )));
        }
        self.window_start = now;
        self.window_bytes = 0;
        Ok(())
    }
}

const PART_FILE_PREFIX: &str = ".landrop-";
const PART_FILE_SUFFIX: &str = ".part";

/// Exactly the names `create_partial_file` generates: `.landrop-<uuid>.part`
/// with a lowercase hyphenated UUID. Nothing else is ever swept.
fn is_part_file_name(name: &str) -> bool {
    name.strip_prefix(PART_FILE_PREFIX)
        .and_then(|rest| rest.strip_suffix(PART_FILE_SUFFIX))
        .is_some_and(|id| {
            uuid::Uuid::try_parse(id).is_ok_and(|uuid| uuid.hyphenated().to_string() == id)
        })
}

/// `dd.mm.yyyy`, the subfolder name used when receives are sorted by date.
fn is_date_folder_name(name: &str) -> bool {
    name.len() == 10
        && name.bytes().enumerate().all(|(index, byte)| match index {
            2 | 5 => byte == b'.',
            _ => byte.is_ascii_digit(),
        })
}

/// Delete one stale part file. "Stale" means last written before this run
/// started: a part file of a receive in flight is always newer.
fn remove_stale_part_file(path: &Path, started: std::time::SystemTime) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|metadata| {
        metadata.is_file()
            && metadata.modified().is_ok_and(|modified| modified < started)
            && std::fs::remove_file(path).is_ok()
    })
}

fn sweep_part_files_in(directory: &Path, started: std::time::SystemTime, is_root: bool) -> usize {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.filter_map(Result::ok) {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        // `DirEntry::file_type` does not follow links.
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_file() && is_part_file_name(name) {
            removed += usize::from(remove_stale_part_file(&entry.path(), started));
        } else if is_root && kind.is_dir() && is_date_folder_name(name) {
            removed += sweep_part_files_in(&entry.path(), started, false);
        }
    }
    removed
}

/// Delete part files that an earlier run left behind (crash, kill, power
/// loss) in the receive roots and their date subfolders, which is where
/// `receive_file` creates them. Only regular files with the exact part-file
/// name, last written before `started`, are removed. Returns the count.
/// Blocking filesystem work: run it off the async workers.
pub(crate) fn sweep_stale_part_files(roots: &[PathBuf], started: std::time::SystemTime) -> usize {
    let mut swept: Vec<&PathBuf> = Vec::new();
    let mut removed = 0;
    for root in roots {
        if swept.contains(&root) {
            continue;
        }
        swept.push(root);
        removed += sweep_part_files_in(root, started, true);
    }
    removed
}

/// Where files go when no receive folder is configured.
pub(crate) fn default_receive_root(data_dir: &Path) -> PathBuf {
    #[cfg(target_os = "android")]
    {
        data_dir.join("files").join("received")
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = data_dir;
        PathBuf::from(dirs_next_downloads())
    }
}

/// Short reason sent to the (unauthenticated) peer in a negative
/// acknowledgement. A storage error's text holds absolute paths, free-space
/// figures and OS detail that the sender has no business seeing: the peer
/// gets the category, and the full error stays in the local log.
pub(crate) fn nack_reason(error: &AppError) -> &'static str {
    match error {
        AppError::DiskFull { .. } => "not enough disk space",
        AppError::Storage(_) => "could not write file",
        AppError::Context { source, .. } => nack_reason(source),
        _ => "transfer was interrupted",
    }
}

/// Sent when a unit arrived but could not be handed to the app.
const NACK_NOT_DELIVERED: &str = "receiver could not process the message";

/// Counts the bytes of an encoding without storing them.
struct ByteCounter(usize);

impl std::io::Write for ByteCounter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0 += buf.len();
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn ensure_frame_fits(msg: &Message) -> Result<(), AppError> {
    let mut counter = ByteCounter(0);
    serde_json::to_writer(&mut counter, msg).map_err(encode_error)?;
    if counter.0 > MAX_CONTROL_FRAME_BYTES {
        return Err(AppError::TextTooLong);
    }
    Ok(())
}

fn encode_error(error: serde_json::Error) -> AppError {
    AppError::internal(format!("Failed to encode message: {error}"))
}

/// Refuse, before connecting, a text whose frame cannot be sent. The limit
/// applies to the encoded frame: JSON escapes (quotes, backslashes, control
/// characters) and the optional fields all count, so a text can be within
/// `MAX_TEXT_BYTES` and still not fit.
pub(crate) fn ensure_sendable_text(text: &str, meta: &UnitMeta) -> Result<(), AppError> {
    if text.len() > MAX_TEXT_BYTES {
        return Err(AppError::TextTooLong);
    }
    ensure_frame_fits(&Message::Text {
        text: text.to_string(),
        id: meta.id.clone(),
        reply_to: meta.reply_to.clone(),
        reply_preview: meta.reply_preview.clone(),
        // The widest timestamp, so the real one always fits.
        sent_at: meta.id.as_ref().map(|_| u64::MAX),
    })
}

/// Refuse, before connecting, a chat event whose frame cannot be sent.
pub(crate) fn ensure_sendable_chat(event: &ChatEvent) -> Result<(), AppError> {
    if let ChatEvent::Edit { text, .. } = event
        && text.len() > MAX_TEXT_BYTES
    {
        return Err(AppError::TextTooLong);
    }
    ensure_frame_fits(&event.clone().into_message())
}

/// A session carries one unit (text, chat event, or file batch), as every
/// released sender since 1.2 sends it. After the unit only `done` may follow,
/// or a clean close where `allow_clean_eof` (legacy text senders). Anything
/// else ends the session, so one connection cannot loop units for ever.
pub(crate) async fn expect_unit_end(
    conn: &Connection,
    allow_clean_eof: bool,
) -> Result<(), AppError> {
    match conn.recv_message().await? {
        Some(Message::Done) => Ok(()),
        None if allow_clean_eof => Ok(()),
        None => Err(AppError::protocol(
            "Peer closed the session before sending Done",
        )),
        Some(other) => Err(AppError::protocol(format!(
            "Unexpected {} message after the unit; a session carries one unit",
            message_kind(&other)
        ))),
    }
}

/// Acknowledge a unit only when it was committed and its event reached the
/// app; refuse it otherwise. Units without an id (1.8.x senders) get no
/// frame. Returns the local error to log, if any.
pub(crate) async fn ack_committed_unit<E: std::fmt::Display>(
    conn: &Connection,
    id: Option<&str>,
    emitted: Result<(), E>,
) -> Result<(), AppError> {
    let outcome = emitted.map_err(|error| {
        AppError::internal(format!(
            "Received unit could not be delivered to the app: {error}"
        ))
    });
    if let Some(id) = id {
        let reply = outcome.as_ref().map(|_| ()).map_err(|_| NACK_NOT_DELIVERED);
        // An `ack`-capable sender that does not get this frame reports the
        // unit as unconfirmed although it was committed here.
        crate::logging::warn_on_err(
            send_ack(conn, id, reply).await,
            "acknowledge a received unit",
        );
    }
    outcome
}

static RECEIVE_FINALIZE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

const PROGRESS_EMIT_MIN_INTERVAL: Duration = Duration::from_millis(100);

/// Rate-limits `lan_transfer_progress` emissions to at most one per 100 ms or
/// per 1% of total bytes — whichever comes first. A 10 GB transfer otherwise
/// serializes 40k+ events into the WebView. Terminal events bypass this.
struct ProgressThrottle {
    last_emit: Option<Instant>,
    last_bytes: u64,
    min_bytes_delta: u64,
}

impl ProgressThrottle {
    fn new(total_bytes: u64) -> Self {
        Self {
            last_emit: None,
            last_bytes: 0,
            min_bytes_delta: (total_bytes / 100).max(1),
        }
    }

    fn should_emit(&mut self, transferred_bytes: u64) -> bool {
        let due_time = self
            .last_emit
            .is_none_or(|at| at.elapsed() >= PROGRESS_EMIT_MIN_INTERVAL);
        let due_bytes = transferred_bytes.saturating_sub(self.last_bytes) >= self.min_bytes_delta;
        if due_time || due_bytes {
            self.last_emit = Some(Instant::now());
            self.last_bytes = transferred_bytes;
            true
        } else {
            false
        }
    }
}

/// Result of a send that completed without error.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum SendStatus {
    /// The receiver acknowledged committing the unit.
    Delivered,
    /// Written and terminated with `done`, and the peer is not known to
    /// acknowledge (1.8.x peer, capabilities unknown, or no message id). For
    /// a peer that advertises `ack`, a missing acknowledgement is an error
    /// (`AppError::DeliveryUnconfirmed`) instead.
    Sent,
    /// The peer does not support this operation (chat frame to a non-`chat2` peer).
    Unsupported,
}

/// Upper bound for a quoted-message preview on the wire (200 chars of UTF-8).
const MAX_REPLY_PREVIEW_BYTES: usize = 800;

/// Optional v2 identifiers carried by a text or batch unit.
#[derive(Debug, Clone, Default)]
pub(crate) struct UnitMeta {
    pub(crate) id: Option<String>,
    pub(crate) reply_to: Option<String>,
    pub(crate) reply_preview: Option<String>,
}

/// Where `lan_transfer_progress` events go, tagged with the message and peer
/// they belong to so the UI can track several transfers at once.
#[derive(Clone, Copy, Default)]
pub(crate) struct ProgressSink<'a> {
    pub(crate) handle: Option<&'a AppHandle>,
    pub(crate) message_id: Option<&'a str>,
    pub(crate) peer_id: Option<&'a str>,
}

impl ProgressSink<'_> {
    pub(crate) fn emit(&self, progress: TransferProgress<'_>) {
        let Some(handle) = self.handle else {
            return;
        };
        events::transfer_progress(handle, &progress.for_unit(self.message_id, self.peer_id));
    }
}

/// Whole-unit receive progress. The protocol announces each file's size only
/// when that file starts, so `total_bytes` is the sum of sizes announced so far
/// and grows as a batch proceeds; `total_files` is known from the batch header.
/// Intermediate events are throttled to ~10 Hz per unit, not per file.
pub(crate) struct ReceiveProgress<'a> {
    sink: ProgressSink<'a>,
    total_files: u32,
    received_files: u32,
    total_bytes: u64,
    received_bytes: u64,
    last_emit: Option<Instant>,
}

impl<'a> ReceiveProgress<'a> {
    pub(crate) fn new(sink: ProgressSink<'a>, total_files: u32) -> Self {
        Self {
            sink,
            total_files,
            received_files: 0,
            total_bytes: 0,
            received_bytes: 0,
            last_emit: None,
        }
    }

    /// Android resolves its private receive directory through the app handle.
    #[cfg(target_os = "android")]
    pub(crate) fn handle(&self) -> Option<&'a AppHandle> {
        self.sink.handle
    }

    fn counters(&self) -> ReceiveCounters {
        ReceiveCounters {
            total_files: self.total_files,
            received_files: self.received_files,
            total_bytes: self.total_bytes,
            received_bytes: self.received_bytes,
        }
    }

    /// Emit unconditionally (start and terminal phases).
    pub(crate) fn emit(&mut self, phase: TransferPhase, current_file: Option<&str>) {
        if self.sink.handle.is_none() {
            return;
        }
        self.sink
            .emit(TransferProgress::receive(phase, self.counters()).current_file(current_file));
        self.last_emit = Some(Instant::now());
    }

    pub(crate) fn emit_error(&self, error: &AppError) {
        self.sink.emit(TransferProgress::receive_failed(
            self.counters(),
            &error.to_string(),
        ));
    }

    fn due(&self) -> bool {
        self.sink.handle.is_some()
            && self
                .last_emit
                .is_none_or(|at| at.elapsed() >= PROGRESS_EMIT_MIN_INTERVAL)
    }

    /// A file header arrived announcing `size` more bytes.
    pub(crate) fn begin_file(&mut self, size: u64) {
        self.total_bytes = self.total_bytes.saturating_add(size);
    }

    fn add_bytes(&mut self, bytes: u64, current_file: &str) {
        self.received_bytes = self.received_bytes.saturating_add(bytes);
        if self.due() {
            self.emit(TransferPhase::Transferring, Some(current_file));
        }
    }

    pub(crate) fn finish_file(&mut self, current_file: &str) {
        self.received_files = self.received_files.saturating_add(1);
        if self.due() {
            self.emit(TransferPhase::Transferring, Some(current_file));
        }
    }
}

/// Run `work` until it finishes or `cancel` fires. Cancelling drops the work
/// future, which closes its connection; the receiver then sees an incomplete
/// transfer and removes its partial file.
pub(crate) async fn with_cancel<T>(
    cancel: Option<&CancellationToken>,
    work: impl Future<Output = Result<T, AppError>>,
) -> Result<T, AppError> {
    let Some(cancel) = cancel else {
        return work.await;
    };
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(AppError::Cancelled),
        result = work => result,
    }
}

fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

/// At most `max_bytes` of `text`, cut on a character boundary.
fn truncate_utf8(text: &str, max_bytes: usize) -> String {
    let end = text.floor_char_boundary(max_bytes);
    text.get(..end).unwrap_or(text).to_string()
}

pub(crate) struct Connection {
    reader: Mutex<OwnedReadHalf>,
    writer: Mutex<OwnedWriteHalf>,
    /// The peer advertises `ack` (see `mark_ack_capable`).
    ack_capable: AtomicBool,
    #[cfg(windows)]
    tailnet_route: Option<(
        std::net::Ipv4Addr,
        Option<super::windows_tailnet::RouteBinding>,
    )>,
}

impl Connection {
    fn from_stream(stream: TcpStream) -> Self {
        #[cfg(windows)]
        let tailnet_route = stream
            .peer_addr()
            .ok()
            .and_then(|address| match address.ip() {
                std::net::IpAddr::V4(ip) if super::tailscale::is_tailscale_ipv4(ip) => {
                    Some((ip, super::windows_tailnet::binding_for(ip)))
                }
                _ => None,
            });
        let (reader, writer) = stream.into_split();
        Self {
            reader: Mutex::new(reader),
            writer: Mutex::new(writer),
            ack_capable: AtomicBool::new(false),
            #[cfg(windows)]
            tailnet_route,
        }
    }

    /// The peer is known to advertise `ack`. From then on a unit that carried
    /// an id and gets no acknowledgement is a failed send, not `Sent`.
    pub(crate) fn mark_ack_capable(&self) {
        self.ack_capable.store(true, Ordering::Relaxed);
    }

    fn is_ack_capable(&self) -> bool {
        self.ack_capable.load(Ordering::Relaxed)
    }

    /// Windows tailnet sockets must never continue under a stale adapter/profile
    /// snapshot. This is route validation, not cryptographic UUID authentication.
    pub(super) fn ensure_current_route(&self) -> Result<(), AppError> {
        #[cfg(windows)]
        if let Some((ip, binding)) = self.tailnet_route
            && (binding.is_none() || super::windows_tailnet::binding_for(ip) != binding)
        {
            return Err(AppError::connection(
                "Tailscale route changed; reconnect before sending again",
            ));
        }
        Ok(())
    }

    /// Accept incoming connection: read sender's UUID, send our UUID back.
    /// Returns (connection, sender_uuid_string).
    pub(crate) async fn from_incoming(
        mut stream: TcpStream,
        my_uuid: &[u8; 16],
    ) -> Result<(Arc<Self>, String), AppError> {
        stream.set_nodelay(true)?;

        let peer_uuid = time::timeout(HANDSHAKE_TIMEOUT, async {
            // Read sender's UUID and return ours. This identifies a peer but does
            // not cryptographically authenticate it.
            let mut peer_uuid = [0u8; 16];
            stream
                .read_exact(&mut peer_uuid)
                .await
                .map_err(|e| AppError::io("Failed to read peer identity", e))?;
            stream
                .write_all(my_uuid)
                .await
                .map_err(|e| AppError::io("Failed to send local identity", e))?;
            stream
                .flush()
                .await
                .map_err(|e| AppError::io("Failed to flush identity handshake", e))?;
            Ok::<[u8; 16], AppError>(peer_uuid)
        })
        .await
        .map_err(|_| AppError::timeout("Incoming identity handshake timed out"))??;

        let sender_id = uuid::Uuid::from_bytes(peer_uuid).to_string();
        Ok((Arc::new(Self::from_stream(stream)), sender_id))
    }

    /// Connect to a peer: send our UUID and verify the UUID they return.
    pub(crate) async fn from_outgoing(
        mut stream: TcpStream,
        my_uuid: &[u8; 16],
        expected_peer_uuid: &[u8; 16],
    ) -> Result<Arc<Self>, AppError> {
        stream.set_nodelay(true)?;

        let peer_uuid = time::timeout(HANDSHAKE_TIMEOUT, async {
            stream
                .write_all(my_uuid)
                .await
                .map_err(|e| AppError::io("Failed to send local identity", e))?;
            stream
                .flush()
                .await
                .map_err(|e| AppError::io("Failed to flush identity handshake", e))?;

            let mut peer_uuid = [0u8; 16];
            stream
                .read_exact(&mut peer_uuid)
                .await
                .map_err(|e| AppError::io("Failed to read peer identity", e))?;
            Ok::<[u8; 16], AppError>(peer_uuid)
        })
        .await
        .map_err(|_| AppError::timeout("Outgoing identity handshake timed out"))??;

        if peer_uuid != *expected_peer_uuid {
            let expected = uuid::Uuid::from_bytes(*expected_peer_uuid);
            let received = uuid::Uuid::from_bytes(peer_uuid);
            return Err(AppError::protocol(format!(
                "Peer identity mismatch: expected {expected}, received {received}"
            )));
        }

        Ok(Arc::new(Self::from_stream(stream)))
    }

    pub(crate) async fn send_message(&self, msg: &Message) -> Result<(), AppError> {
        let mut w = self.writer.lock().await;
        self.ensure_current_route()?;
        write_message(&mut w, msg).await?;
        time::timeout(CONTROL_IO_TIMEOUT, w.flush())
            .await
            .map_err(|_| AppError::timeout("Timed out flushing control message"))?
            .map_err(|e| AppError::io("Failed to flush control message", e))?;
        self.ensure_current_route()?;
        Ok(())
    }

    /// Read one framed message.
    ///
    /// `Ok(None)` means the peer closed cleanly before sending any byte of the
    /// next frame. A partial length, partial payload, timeout, invalid JSON, or
    /// invalid message is an error.
    pub(crate) async fn recv_message(&self) -> Result<Option<Message>, AppError> {
        let mut r = self.reader.lock().await;
        self.ensure_current_route()?;
        let mut len_buf = [0u8; 4];
        // One budget for the whole frame: three separate timeouts would let a
        // peer stretch a single frame to three times the limit.
        let deadline = time::Instant::now() + CONTROL_IO_TIMEOUT;

        let first_byte_count = time::timeout_at(deadline, r.read(&mut len_buf[..1]))
            .await
            .map_err(|_| AppError::timeout("Timed out waiting for a control message"))?
            .map_err(|e| AppError::io("Failed to read control frame", e))?;
        if first_byte_count == 0 {
            return Ok(None);
        }

        time::timeout_at(deadline, r.read_exact(&mut len_buf[1..]))
            .await
            .map_err(|_| AppError::timeout("Timed out reading control frame length"))?
            .map_err(|e| AppError::io("Truncated control frame length", e))?;

        let len = u32::from_be_bytes(len_buf) as usize;

        if len == 0 {
            return Err(AppError::protocol("Empty control frame"));
        }
        if len > MAX_CONTROL_FRAME_BYTES {
            return Err(AppError::protocol(format!(
                "Control message too large: {len} bytes (maximum {MAX_CONTROL_FRAME_BYTES})"
            )));
        }

        let mut buf = vec![0u8; len];
        time::timeout_at(deadline, r.read_exact(&mut buf))
            .await
            .map_err(|_| AppError::timeout("Timed out reading control frame payload"))?
            .map_err(|e| AppError::io("Truncated control frame payload", e))?;

        let message: Message = serde_json::from_slice(&buf)
            .map_err(|e| AppError::protocol(format!("Invalid control message: {e}")))?;
        validate_message(&message)?;
        self.ensure_current_route()?;
        Ok(Some(message))
    }

    #[cfg(all(test, windows))]
    pub(crate) async fn recv_raw(&self, buf: &mut [u8]) -> Result<usize, AppError> {
        let deadline = time::Instant::now() + FILE_IDLE_TIMEOUT;
        match self.recv_raw_until(buf, deadline).await? {
            Some(read) => Ok(read),
            None => Err(AppError::timeout(
                "File transfer timed out waiting for data",
            )),
        }
    }

    /// Read file bytes, waiting no later than `deadline`. `Ok(None)` means
    /// nothing arrived in time; the caller decides whether that is a stall.
    async fn recv_raw_until(
        &self,
        buf: &mut [u8],
        deadline: time::Instant,
    ) -> Result<Option<usize>, AppError> {
        if buf.is_empty() {
            return Ok(Some(0));
        }

        let mut r = self.reader.lock().await;
        self.ensure_current_route()?;
        let Ok(read) = time::timeout_at(deadline, r.read(buf)).await else {
            return Ok(None);
        };
        let read = read.map_err(|e| AppError::io("Failed to receive file data", e))?;
        self.ensure_current_route()?;
        if read == 0 {
            return Err(AppError::protocol(
                "Peer closed the connection before the file was complete",
            ));
        }
        Ok(Some(read))
    }
}

fn id_too_long(id: Option<&String>) -> bool {
    id.is_some_and(|id| id.is_empty() || id.len() > MAX_MESSAGE_ID_BYTES)
}

fn validate_message(msg: &Message) -> Result<(), AppError> {
    let violation = match msg {
        Message::Identity {
            app,
            alias,
            device_type,
            caps,
        } if app.len() > 32
            || alias.len() > 256
            || device_type.len() > 32
            || caps.len() > MAX_WIRE_CAPS
            || caps.iter().any(|cap| cap.len() > MAX_WIRE_CAP_BYTES) =>
        {
            "Discovery identity fields exceed their size limits".to_string()
        }
        Message::Text { text, .. } if text.len() > MAX_TEXT_BYTES => format!(
            "Text message too large: {} bytes (maximum {MAX_TEXT_BYTES})",
            text.len()
        ),
        Message::Text { id, reply_to, .. } | Message::Batch { id, reply_to, .. }
            if id_too_long(id.as_ref()) || id_too_long(reply_to.as_ref()) =>
        {
            "Message identifier is empty or too long".to_string()
        }
        Message::Text { reply_preview, .. } | Message::Batch { reply_preview, .. }
            if reply_preview
                .as_ref()
                .is_some_and(|preview| preview.len() > MAX_REPLY_PREVIEW_BYTES) =>
        {
            "Reply preview is too long".to_string()
        }
        Message::File { name, .. } | Message::Dir { name }
            if name.len() > MAX_TRANSFER_PATH_BYTES =>
        {
            format!(
                "Transfer path too long: {} bytes (maximum {MAX_TRANSFER_PATH_BYTES})",
                name.len()
            )
        }
        Message::Batch { count, .. } if *count > MAX_BATCH_FILES => {
            format!("Batch contains too many files: {count} (maximum {MAX_BATCH_FILES})")
        }
        Message::Ack { id, error, .. }
            if id_too_long(Some(id))
                || error
                    .as_ref()
                    .is_some_and(|e| e.len() > MAX_ACK_ERROR_BYTES) =>
        {
            "Acknowledgement fields exceed their size limits".to_string()
        }
        Message::Chat {
            kind,
            id,
            text,
            emoji,
        } if kind.len() > MAX_CHAT_KIND_BYTES
            || id_too_long(Some(id))
            || text.as_ref().is_some_and(|t| t.len() > MAX_TEXT_BYTES)
            || emoji.as_ref().is_some_and(|e| e.len() > MAX_EMOJI_BYTES) =>
        {
            "Chat event fields exceed their size limits".to_string()
        }
        _ => return Ok(()),
    };
    Err(AppError::protocol(violation))
}

/// Encode one control frame (`u32` big-endian length + JSON) into a single
/// buffer so it leaves in one write rather than two small segments.
fn encode_frame(msg: &Message) -> Result<Vec<u8>, AppError> {
    validate_message(msg)?;
    let mut frame = vec![0u8; 4];
    serde_json::to_writer(&mut frame, msg).map_err(encode_error)?;
    let json_len = frame.len() - 4;
    if json_len > MAX_CONTROL_FRAME_BYTES {
        return Err(AppError::protocol(format!(
            "Control message too large: {json_len} bytes (maximum {MAX_CONTROL_FRAME_BYTES})"
        )));
    }
    let len = u32::try_from(json_len)
        .map_err(|_| AppError::protocol("Control message length exceeds protocol capacity"))?
        .to_be_bytes();
    // The four bytes reserved above always exist.
    if let Some(prefix) = frame.first_chunk_mut::<4>() {
        *prefix = len;
    }
    Ok(frame)
}

/// Write a framed message directly to a writer (caller already holds the lock)
async fn write_message(
    w: &mut tokio::net::tcp::OwnedWriteHalf,
    msg: &Message,
) -> Result<(), AppError> {
    let frame = encode_frame(msg)?;
    time::timeout(CONTROL_IO_TIMEOUT, w.write_all(&frame))
        .await
        .map_err(|_| AppError::timeout("Timed out sending control message"))?
        .map_err(|e| AppError::io("Failed to send control message", e))
}

async fn write_file_chunk(w: &mut OwnedWriteHalf, bytes: &[u8]) -> Result<(), AppError> {
    time::timeout(FILE_IDLE_TIMEOUT, w.write_all(bytes))
        .await
        .map_err(|_| AppError::timeout("File transfer timed out while sending data"))?
        .map_err(|e| AppError::io("Failed to send file data", e))
}

// ─── On-demand send functions ───

/// Bind Windows tailnet traffic to the verified adapter's own source address.
/// No system route, VPN setting, or Tailscale control API is changed here.
async fn connect_stream(addr: SocketAddr) -> Result<TcpStream, AppError> {
    #[cfg(windows)]
    if let std::net::IpAddr::V4(ip) = addr.ip()
        && super::tailscale::is_tailscale_ipv4(ip)
    {
        let binding = super::windows_tailnet::binding_for(ip).ok_or_else(|| {
            AppError::connection("No current Tailscale host route for this device")
        })?;
        let socket = tokio::net::TcpSocket::new_v4()?;
        socket
            .bind(SocketAddr::from((binding.local_ipv4, 0)))
            .map_err(|_| AppError::connection("Cannot bind the current Tailscale adapter"))?;
        let stream = socket.connect(addr).await?;
        if super::windows_tailnet::binding_for(ip) != Some(binding) {
            return Err(AppError::connection(
                "Tailscale route changed during connection",
            ));
        }
        return Ok(stream);
    }
    Ok(TcpStream::connect(addr).await?)
}

/// The peer's listener address. `peer_ip` comes from discovery or the UI.
fn peer_address(peer_ip: &str) -> Result<SocketAddr, AppError> {
    format!("{peer_ip}:{TCP_PORT}")
        .parse()
        .map_err(|e: std::net::AddrParseError| AppError::invalid_input(e.to_string()))
}

/// Establish and verify a route before any transfer payload is sent.
pub(crate) async fn connect_to_peer(
    peer_ip: &str,
    my_uuid: &[u8; 16],
    expected_peer_uuid: &[u8; 16],
) -> Result<Arc<Connection>, AppError> {
    connect_at(peer_address(peer_ip)?, my_uuid, expected_peer_uuid).await
}

async fn connect_at(
    addr: SocketAddr,
    my_uuid: &[u8; 16],
    expected_peer_uuid: &[u8; 16],
) -> Result<Arc<Connection>, AppError> {
    time::timeout(Duration::from_secs(3), async {
        let stream = connect_stream(addr)
            .await
            .map_err(|e| AppError::connection(format!("Cannot connect to {addr}: {e}")))?;
        Connection::from_outgoing(stream, my_uuid, expected_peer_uuid).await
    })
    .await
    .map_err(|_| AppError::timeout(format!("Connection timeout to {addr}")))?
}

pub(crate) async fn send_text_on_connection(
    conn: &Connection,
    text: &str,
    meta: &UnitMeta,
) -> Result<SendStatus, AppError> {
    conn.send_message(&Message::Text {
        text: text.to_string(),
        id: meta.id.clone(),
        reply_to: meta.reply_to.clone(),
        reply_preview: meta.reply_preview.clone(),
        // Only v2 sends (with an id) carry a timestamp, so id-less sends keep
        // the exact 1.8.x frame.
        sent_at: meta.id.as_ref().map(|_| now_unix_ms()),
    })
    .await?;
    conn.send_message(&Message::Done).await?;
    match &meta.id {
        Some(id) => await_ack(conn, id, ACK_TIMEOUT).await,
        None => Ok(SendStatus::Sent),
    }
}

/// Send one chat event (edit/delete/react). Callers must have checked that
/// the peer advertises `chat2`.
pub(crate) async fn send_chat_on_connection(
    conn: &Connection,
    event: ChatEvent,
) -> Result<SendStatus, AppError> {
    let id = event.id().to_string();
    conn.send_message(&event.into_message()).await?;
    conn.send_message(&Message::Done).await?;
    await_ack(conn, &id, ACK_TIMEOUT).await
}

/// After `done`, wait for the receiver's acknowledgement of `id`.
/// LanDrop 1.8.x receivers close right after `done`, so EOF returns at once.
async fn await_ack(conn: &Connection, id: &str, wait: Duration) -> Result<SendStatus, AppError> {
    match time::timeout(wait, conn.recv_message()).await {
        Ok(Ok(Some(Message::Ack {
            id: acked,
            ok,
            error,
        }))) if acked == id => {
            if ok {
                Ok(SendStatus::Delivered)
            } else {
                Err(AppError::Rejected(
                    error
                        .filter(|error| !error.trim().is_empty())
                        .unwrap_or_else(|| "The receiver rejected the message".into()),
                ))
            }
        }
        // EOF, timeout, a reset after `done`, or an unrelated frame: the unit
        // was written in full but its commit cannot be confirmed. A peer that
        // advertises `ack` always answers, so for it this is a failure the
        // user can retry (receivers merge a retry by its id). A 1.8.x peer
        // never answers; for it "sent" is all that can be said.
        _ if conn.is_ack_capable() => Err(AppError::DeliveryUnconfirmed),
        _ => Ok(SendStatus::Sent),
    }
}

/// Receiver side: acknowledge a committed (or failed) unit that carried an id.
pub(crate) async fn send_ack(
    conn: &Connection,
    id: &str,
    result: Result<(), &str>,
) -> Result<(), AppError> {
    let (ok, error) = match result {
        Ok(()) => (true, None),
        Err(error) => (false, Some(truncate_utf8(error, MAX_ACK_ERROR_BYTES))),
    };
    conn.send_message(&Message::Ack {
        id: id.to_string(),
        ok,
        error,
    })
    .await
}

/// Open the LanDrop TCP handshake only and return the peer UUID.
pub(crate) async fn probe_peer_id(peer_ip: &str, my_uuid: &[u8; 16]) -> Result<String, AppError> {
    let addr = peer_address(peer_ip)?;

    time::timeout(Duration::from_millis(700), async {
        let mut stream = connect_stream(addr)
            .await
            .map_err(|e| AppError::connection(format!("Cannot connect to {addr}: {e}")))?;
        stream.set_nodelay(true)?;
        stream.write_all(my_uuid).await?;
        stream.flush().await?;

        let mut peer_uuid = [0u8; 16];
        stream.read_exact(&mut peer_uuid).await?;
        Ok(uuid::Uuid::from_bytes(peer_uuid).to_string())
    })
    .await
    .map_err(|_| AppError::timeout(format!("Probe timeout to {addr}")))?
}

/// Application identity returned by a discovery probe.
#[derive(Debug, Clone)]
pub(crate) struct PeerInfo {
    pub(crate) id: String,
    pub(crate) alias: String,
    pub(crate) device_type: String,
    pub(crate) caps: Vec<String>,
}

/// Confirm that a tailnet node actually runs LanDrop, including its application
/// response rather than treating arbitrary UUID-shaped bytes as discovery.
pub(crate) async fn probe_peer_info(
    peer_ip: &str,
    my_uuid: &[u8; 16],
) -> Result<PeerInfo, AppError> {
    probe_peer_info_at(peer_address(peer_ip)?, my_uuid).await
}

async fn probe_peer_info_at(addr: SocketAddr, my_uuid: &[u8; 16]) -> Result<PeerInfo, AppError> {
    time::timeout(Duration::from_secs(3), async {
        let mut stream = connect_stream(addr).await?;
        stream.write_all(my_uuid).await?;
        let mut remote = [0; 16];
        stream.read_exact(&mut remote).await?;
        let conn = Connection::from_stream(stream);
        conn.send_message(&Message::Discover).await?;
        match conn.recv_message().await? {
            Some(Message::Identity {
                app,
                alias,
                device_type,
                caps,
            }) if app == "LanDrop" => Ok(PeerInfo {
                id: uuid::Uuid::from_bytes(remote).to_string(),
                alias: super::identity::sanitize_alias(&alias),
                device_type,
                caps: parse_caps(&caps.join(",")),
            }),
            _ => Err(AppError::protocol("Peer did not identify as LanDrop")),
        }
    })
    .await
    .map_err(|_| AppError::timeout(format!("LanDrop discovery timed out at {addr}")))?
}

/// Resolve the files to send (folders walked, symlinks skipped) and their
/// combined size. Synchronous filesystem work: run on the blocking pool.
fn collect_send_entries(paths: &[String]) -> Result<(Vec<(String, PathBuf)>, u64), AppError> {
    let mut file_entries: Vec<(String, PathBuf)> = Vec::new();

    for path_str in paths {
        let path = Path::new(path_str);

        if path
            .symlink_metadata()
            .is_ok_and(|m| m.file_type().is_symlink())
        {
            continue;
        }

        if path.is_dir() {
            let dir_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("folder")
                .to_string();

            for entry in WalkDir::new(path)
                .follow_links(false)
                .into_iter()
                .filter_map(|e| e.ok())
            {
                if entry.file_type().is_file() {
                    let rel = entry.path().strip_prefix(path).unwrap_or(entry.path());
                    let name = format!("{}/{}", dir_name, rel.to_string_lossy().replace('\\', "/"));
                    file_entries.push((name, entry.path().to_path_buf()));
                }
            }
        } else if path.is_file() {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file")
                .to_string();
            file_entries.push((name, path.to_path_buf()));
        } else {
            // File doesn't exist or can't be accessed — report error instead of silently skipping
            return Err(AppError::invalid_input(format!(
                "File not accessible: {}",
                path.display()
            )));
        }
    }

    if file_entries.is_empty() {
        return Err(AppError::invalid_input("No files to send"));
    }

    let mut total = 0u64;
    for (_, fp) in &file_entries {
        let metadata = std::fs::metadata(fp).map_err(|e| {
            AppError::io(format!("Failed to read metadata for {}", fp.display()), e)
        })?;
        total = total.checked_add(metadata.len()).ok_or_else(|| {
            AppError::invalid_input("Combined transfer size exceeds protocol capacity")
        })?;
    }
    Ok((file_entries, total))
}

/// Prepare files before opening a verified connection, then send exactly once.
pub(crate) async fn send_files_on_connection<F>(
    paths: &[String],
    meta: &UnitMeta,
    sink: ProgressSink<'_>,
    connect: F,
) -> Result<SendStatus, AppError>
where
    F: Future<Output = Result<Arc<Connection>, AppError>>,
{
    let owned_paths = paths.to_vec();
    let collected = tokio::task::spawn_blocking(move || collect_send_entries(&owned_paths))
        .await
        .map_err(|e| AppError::from(e).context("Failed to prepare files"))?;
    let (file_entries, total_size) = match collected {
        Ok(collected) => collected,
        Err(error) => {
            if let Some(h) = sink.handle {
                events::lan_log(h, LogLevel::Error, &error.to_string());
            }
            return Err(error);
        }
    };

    let batch_count = u32::try_from(file_entries.len())
        .map_err(|_| AppError::invalid_input("Too many files for one transfer"))?;
    if batch_count > MAX_BATCH_FILES {
        return Err(AppError::invalid_input(format!(
            "Batch contains too many files: {batch_count} (maximum {MAX_BATCH_FILES})"
        )));
    }
    let total_files = file_entries.len();

    let conn = connect.await?;

    sink.emit(TransferProgress::send(
        TransferPhase::Start,
        SendCounters {
            total_bytes: total_size,
            total_files,
            sent_bytes: 0,
            sent_files: 0,
        },
    ));

    // Use writer lock for atomic sends (no interleaving with concurrent operations)
    let mut w = conn.writer.lock().await;
    conn.ensure_current_route()?;

    // Always send batch header so receiver knows what to expect
    write_message(
        &mut w,
        &Message::Batch {
            count: batch_count,
            id: meta.id.clone(),
            reply_to: meta.reply_to.clone(),
            reply_preview: meta.reply_preview.clone(),
        },
    )
    .await?;

    let mut sent_bytes: u64 = 0;
    let mut sent_files: usize = 0;
    let mut progress_throttle = ProgressThrottle::new(total_size);
    let mut buf = vec![0u8; CHUNK_SIZE];

    for (name, file_path) in &file_entries {
        // Open first, then obtain metadata from that same handle so the declared
        // size and streamed bytes refer to the same file instance.
        let mut file = tokio::fs::File::open(file_path)
            .await
            .map_err(|e| AppError::io(format!("Failed to open {}", file_path.display()), e))?;
        let metadata = file.metadata().await.map_err(|e| {
            AppError::io(
                format!("Failed to read metadata for {}", file_path.display()),
                e,
            )
        })?;
        if !metadata.is_file() {
            return Err(AppError::invalid_input(format!(
                "Transfer source is no longer a regular file: {}",
                file_path.display()
            )));
        }
        let size = metadata.len();

        // Send dir marker
        conn.ensure_current_route()?;
        if let Some((dir_part, _)) = name.rsplit_once('/') {
            write_message(
                &mut w,
                &Message::Dir {
                    name: dir_part.to_string(),
                },
            )
            .await?;
        }

        // Send file header + raw data
        write_message(
            &mut w,
            &Message::File {
                name: name.clone(),
                size,
            },
        )
        .await?;

        let mut remaining = size;

        while remaining > 0 {
            let to_read = remaining.min(CHUNK_SIZE as u64) as usize;
            #[expect(
                clippy::indexing_slicing,
                reason = "to_read is at most CHUNK_SIZE, the length of buf"
            )]
            let n = file
                .read(&mut buf[..to_read])
                .await
                .map_err(|e| AppError::io(format!("Failed to read {}", file_path.display()), e))?;
            if n == 0 {
                return Err(AppError::invalid_input(format!(
                    "Source file ended early while sending {} ({} bytes still expected)",
                    file_path.display(),
                    remaining
                )));
            }
            conn.ensure_current_route()?;
            #[expect(
                clippy::indexing_slicing,
                reason = "a read returns at most the length of the slice it was given"
            )]
            let chunk = &buf[..n];
            write_file_chunk(&mut w, chunk).await?;
            conn.ensure_current_route()?;
            remaining -= n as u64;
            sent_bytes = sent_bytes
                .checked_add(n as u64)
                .ok_or_else(|| AppError::internal("Sent byte counter overflowed"))?;

            if sink.handle.is_some()
                && (sent_bytes == total_size || progress_throttle.should_emit(sent_bytes))
            {
                sink.emit(
                    TransferProgress::send(
                        TransferPhase::Transferring,
                        SendCounters {
                            total_bytes: total_size,
                            total_files,
                            sent_bytes,
                            sent_files,
                        },
                    )
                    .current_file(Some(name)),
                );
            }
        }

        time::timeout(FILE_IDLE_TIMEOUT, w.flush())
            .await
            .map_err(|_| AppError::timeout("File transfer timed out while flushing data"))?
            .map_err(|e| AppError::io("Failed to flush file data", e))?;
        sent_files += 1;
    }

    // Always send Done so receiver knows the transfer is complete
    conn.ensure_current_route()?;
    write_message(&mut w, &Message::Done).await?;
    time::timeout(CONTROL_IO_TIMEOUT, w.flush())
        .await
        .map_err(|_| AppError::timeout("Timed out flushing transfer completion"))?
        .map_err(|e| AppError::io("Failed to flush transfer completion", e))?;

    drop(w);

    let status = match &meta.id {
        Some(id) => {
            let wait = if conn.is_ack_capable() {
                BATCH_ACK_TIMEOUT
            } else {
                ACK_TIMEOUT
            };
            await_ack(&conn, id, wait).await?
        }
        None => SendStatus::Sent,
    };

    sink.emit(
        TransferProgress::send(
            TransferPhase::Done,
            SendCounters {
                total_bytes: total_size,
                total_files,
                sent_bytes,
                sent_files,
            },
        )
        .status(status),
    );

    Ok(status)
}

// ─── Receive functions (called by incoming TCP handler) ───

pub(crate) async fn receive_file(
    conn: &Connection,
    name: &str,
    size: u64,
    out_folder: &str,
    sort_by_date: bool,
    mut progress: Option<&mut ReceiveProgress<'_>>,
) -> Result<String, AppError> {
    let safe_name = sanitize_relative_path(name);
    #[cfg(target_os = "android")]
    let default_dir = if out_folder.is_empty() {
        use tauri::Manager;
        Some(
            progress
                .as_ref()
                .and_then(|progress| progress.handle())
                .ok_or_else(|| AppError::storage("Android receive storage is unavailable"))?
                .path()
                .app_data_dir()
                .map_err(|_| AppError::storage("Android receive storage is unavailable"))?
                .join("files")
                .join("received"),
        )
    } else {
        None
    };
    #[cfg(not(target_os = "android"))]
    let default_dir: Option<PathBuf> = None;
    let base_dir = resolve_receive_base_dir(out_folder, sort_by_date, default_dir.as_deref())?;
    let desired_out_path = base_dir.join(&safe_name);
    let parent = desired_out_path
        .parent()
        .ok_or_else(|| AppError::storage("Receive path has no parent directory"))?;
    let canonical_base = ensure_receive_directory(&base_dir, parent).await?;

    if let Ok(canonical_out) = desired_out_path.canonicalize()
        && !canonical_out.starts_with(&canonical_base)
    {
        return Err(AppError::storage("Path traversal detected"));
    }

    // A system call (and a child-free one), but it can block on a slow volume.
    let space_path = desired_out_path.clone();
    tokio::task::spawn_blocking(move || check_disk_space(&space_path, size))
        .await
        .map_err(|e| AppError::storage(format!("Failed to check disk space: {e}")))??;

    // The part file lives in the receive base directory (the root or its date
    // folder), not in a nested folder of the transfer: that is the one place
    // the startup sweep has to look. `part` deletes it on every exit that does
    // not finalize it, including this future being dropped mid-receive.
    let (file, mut part) = create_partial_file(&base_dir).await?;
    // Network reads arrive in small pieces; batch them into large disk writes.
    // Declared after `part`, so the handle is released before the file goes.
    let mut file = tokio::io::BufWriter::with_capacity(RECEIVE_WRITE_BUFFER_BYTES, file);
    let mut remaining = size;
    let mut buf = vec![0u8; CHUNK_SIZE];
    let mut stall = StallDetector::new(time::Instant::now());

    while remaining > 0 {
        let to_read = remaining.min(CHUNK_SIZE as u64) as usize;
        #[expect(
            clippy::indexing_slicing,
            reason = "to_read is at most CHUNK_SIZE, the length of buf"
        )]
        let read = loop {
            match conn
                .recv_raw_until(&mut buf[..to_read], stall.deadline())
                .await?
            {
                Some(read) => break read,
                // The window ended in silence: fail, or open the next window.
                None => stall.check(time::Instant::now())?,
            }
        };
        #[expect(
            clippy::indexing_slicing,
            reason = "a read returns at most the length of the slice it was given"
        )]
        let chunk = &buf[..read];
        file.write_all(chunk)
            .await
            .map_err(|e| AppError::storage(format!("Failed to write received file: {e}")))?;
        remaining -= read as u64;
        stall.add(read as u64);
        if remaining > 0 {
            stall.check(time::Instant::now())?;
        }
        if let Some(progress) = progress.as_deref_mut() {
            progress.add_bytes(read as u64, name);
        }
    }

    file.flush()
        .await
        .map_err(|e| AppError::storage(format!("Failed to flush received file: {e}")))?;

    // Close the handle before renaming; Windows does not permit renaming an open
    // file in all configurations.
    drop(file);

    let out_path = finalize_partial_file(&mut part, &desired_out_path).await?;

    Ok(out_path.to_string_lossy().to_string())
}

#[cfg(test)]
pub(crate) async fn receive_batch(
    conn: &Connection,
    count: u32,
    out_folder: &str,
    sort_by_date: bool,
) -> Result<Vec<(String, String, u64)>, AppError> {
    let mut files = ReceivedFiles::default();
    let mut progress = ReceiveProgress::new(ProgressSink::default(), count);
    receive_batch_into(
        conn,
        count,
        out_folder,
        sort_by_date,
        &mut progress,
        &mut files,
    )
    .await?;
    Ok(files.listed)
}

/// Receive a batch, pushing each finalized file into `files` as soon as it is on
/// disk. On error, `files` still lists everything already written so the caller
/// can surface it instead of leaving untracked files in the receive folder.
pub(crate) async fn receive_batch_into(
    conn: &Connection,
    count: u32,
    out_folder: &str,
    sort_by_date: bool,
    progress: &mut ReceiveProgress<'_>,
    files: &mut ReceivedFiles,
) -> Result<(), AppError> {
    // Emit before validation: the caller emits a terminal error even for an
    // invalid batch. Every terminal event must have its own matching start,
    // otherwise it can incorrectly decrement a different active receive.
    progress.emit(TransferPhase::Start, None);

    if count > MAX_BATCH_FILES {
        return Err(AppError::protocol(format!(
            "Batch contains too many files: {count} (maximum {MAX_BATCH_FILES})"
        )));
    }
    files.listed.reserve((count as usize).min(MAX_EVENT_FILES));

    for file_index in 0..count {
        let msg = recv_required_message(conn, "batch item").await?;
        let (name, size) = match msg {
            Message::Dir { .. } => {
                match recv_required_message(conn, "file after directory marker").await? {
                    Message::File { name, size } => (name, size),
                    other => {
                        return Err(AppError::protocol(format!(
                            "Expected file after directory marker, received {}",
                            message_kind(&other)
                        )));
                    }
                }
            }
            Message::File { name, size } => (name, size),
            Message::Done => {
                return Err(AppError::protocol(format!(
                    "Batch ended early after {} of {count} files",
                    files.total()
                )));
            }
            other => {
                return Err(AppError::protocol(format!(
                    "Unexpected {} message in batch at item {}",
                    message_kind(&other),
                    file_index + 1
                )));
            }
        };

        progress.begin_file(size);
        let path = receive_file(
            conn,
            &name,
            size,
            out_folder,
            sort_by_date,
            Some(&mut *progress),
        )
        .await?;
        progress.finish_file(&name);
        files.push(name, path, size);
    }

    match recv_required_message(conn, "batch completion").await? {
        Message::Done => {}
        other => {
            return Err(AppError::protocol(format!(
                "Expected batch completion, received {}",
                message_kind(&other)
            )));
        }
    }

    progress.emit(TransferPhase::Done, None);

    Ok(())
}

// ─── Utility functions ───

async fn recv_required_message(conn: &Connection, context: &str) -> Result<Message, AppError> {
    conn.recv_message()
        .await?
        .ok_or_else(|| AppError::protocol(format!("Peer closed before sending {context}")))
}

async fn ensure_receive_directory(base_dir: &Path, parent: &Path) -> Result<PathBuf, AppError> {
    tokio::fs::create_dir_all(base_dir).await.map_err(|e| {
        AppError::storage(format!(
            "Failed to create receive directory {}: {e}",
            base_dir.display()
        ))
    })?;
    let canonical_base = tokio::fs::canonicalize(base_dir).await.map_err(|e| {
        AppError::storage(format!(
            "Failed to resolve receive directory {}: {e}",
            base_dir.display()
        ))
    })?;

    // Check the nearest existing ancestor before creating missing nested
    // directories. This rejects a pre-existing symlink/junction that escapes the
    // selected receive root before create_dir_all can follow it.
    let mut existing_ancestor = parent.to_path_buf();
    loop {
        match tokio::fs::symlink_metadata(&existing_ancestor).await {
            Ok(_) => break,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if !existing_ancestor.pop() {
                    return Err(AppError::storage("Receive path has no existing ancestor"));
                }
            }
            Err(error) => {
                return Err(AppError::storage(format!(
                    "Failed to inspect receive directory {}: {error}",
                    existing_ancestor.display()
                )));
            }
        }
    }

    let canonical_ancestor = tokio::fs::canonicalize(&existing_ancestor)
        .await
        .map_err(|e| {
            AppError::storage(format!(
                "Failed to resolve receive directory {}: {e}",
                existing_ancestor.display()
            ))
        })?;
    if !canonical_ancestor.starts_with(&canonical_base) {
        return Err(AppError::storage(
            "Receive directory escapes the configured root",
        ));
    }

    tokio::fs::create_dir_all(parent).await.map_err(|e| {
        AppError::storage(format!(
            "Failed to create receive directory {}: {e}",
            parent.display()
        ))
    })?;
    let canonical_parent = tokio::fs::canonicalize(parent).await.map_err(|e| {
        AppError::storage(format!(
            "Failed to resolve receive directory {}: {e}",
            parent.display()
        ))
    })?;
    if !canonical_parent.starts_with(&canonical_base) {
        return Err(AppError::storage(
            "Receive directory escapes the configured root",
        ));
    }

    Ok(canonical_base)
}

fn message_kind(message: &Message) -> &'static str {
    match message {
        Message::Text { .. } => "text",
        Message::File { .. } => "file",
        Message::Dir { .. } => "directory",
        Message::Batch { .. } => "batch",
        Message::Done => "done",
        Message::Discover => "discovery",
        Message::Identity { .. } => "identity",
        Message::Ack { .. } => "acknowledgement",
        Message::Chat { .. } => "chat",
    }
}

/// Owns one partial receive file. Dropping it deletes the file unless the
/// receive finalized it, so no exit path can orphan one: an error, a cancelled
/// session, or the app quitting mid-receive.
struct PartFile {
    path: PathBuf,
    finalized: bool,
}

impl Drop for PartFile {
    fn drop(&mut self) {
        if !self.finalized {
            // Synchronous on purpose: this also runs when the receive future
            // is dropped, where nothing can be awaited.
            if let Err(error) = std::fs::remove_file(&self.path)
                && error.kind() != std::io::ErrorKind::NotFound
            {
                // It stays behind until the next startup sweep removes it.
                tracing::warn!(
                    %error,
                    path = %self.path.display(),
                    "could not remove a partial receive file"
                );
            }
        }
    }
}

async fn create_partial_file(directory: &Path) -> Result<(tokio::fs::File, PartFile), AppError> {
    for _ in 0..PART_FILE_CREATE_ATTEMPTS {
        let path = directory.join(format!(
            "{PART_FILE_PREFIX}{}{PART_FILE_SUFFIX}",
            uuid::Uuid::new_v4()
        ));
        match tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .await
        {
            Ok(file) => {
                return Ok((
                    file,
                    PartFile {
                        path,
                        finalized: false,
                    },
                ));
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(AppError::storage(format!(
                    "Failed to create partial receive file {}: {error}",
                    path.display()
                )));
            }
        }
    }

    Err(AppError::storage(
        "Failed to allocate a unique partial receive file",
    ))
}

async fn finalize_partial_file(
    part: &mut PartFile,
    desired_out_path: &Path,
) -> Result<PathBuf, AppError> {
    let partial_path = part.path.clone();
    let desired_out_path = desired_out_path.to_path_buf();
    // Directory probing and the rename block, so they run on the blocking
    // pool. The lock is taken there too: dropping this future can then never
    // release it between choosing the name and renaming.
    let out_path = tokio::task::spawn_blocking(move || {
        // Serialize final-name selection within this process so simultaneous
        // receives of the same name cannot choose and overwrite the same
        // destination.
        let _guard = RECEIVE_FINALIZE_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let out_path = deduplicate_path(&desired_out_path)?;
        std::fs::rename(&partial_path, &out_path).map_err(|e| {
            AppError::storage(format!(
                "Failed to finalize received file {}: {e}",
                out_path.display()
            ))
        })?;
        Ok::<PathBuf, AppError>(out_path)
    })
    .await
    .map_err(|e| AppError::storage(format!("Failed to finalize received file: {e}")))??;
    part.finalized = true;
    Ok(out_path)
}

fn check_disk_space(path: &Path, needed: u64) -> Result<(), AppError> {
    let required = needed
        .checked_add(DISK_SPACE_RESERVE_BYTES)
        .ok_or_else(|| AppError::storage("File size exceeds supported disk-space accounting"))?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;

        let dir = path.parent().unwrap_or(path);
        let wide: Vec<u16> = dir
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let mut free_bytes: u64 = 0;
        #[expect(unsafe_code, reason = "disk-space query requires the Win32 FFI call")]
        let result = unsafe {
            windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
                windows::core::PCWSTR(wide.as_ptr()),
                Some(&mut free_bytes),
                None,
                None,
            )
        };

        if result.is_ok() && free_bytes < required {
            return Err(AppError::DiskFull {
                needed: format_size(needed),
                available: format_size(free_bytes),
            });
        }
    }

    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    {
        use std::ffi::CString;
        let dir = path.parent().unwrap_or(path);
        let dir_str = dir.to_string_lossy().to_string();
        if let Ok(c_path) = CString::new(dir_str) {
            #[expect(unsafe_code, reason = "statvfs requires a zeroed out-parameter")]
            let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
            #[expect(unsafe_code, reason = "disk-space query requires the libc FFI call")]
            let result = unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) };
            if result == 0 {
                let free_bytes = (stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64);
                if free_bytes < required {
                    return Err(AppError::DiskFull {
                        needed: format_size(needed),
                        available: format_size(free_bytes),
                    });
                }
            }
        }
    }

    #[cfg(not(any(
        target_os = "windows",
        target_os = "linux",
        target_os = "macos",
        target_os = "android"
    )))]
    {
        let _ = (path, needed, required);
    }

    Ok(())
}

/// Windows-style deduplication: file.txt → file (1).txt → file (2).txt.
fn deduplicate_path(path: &Path) -> Result<PathBuf, AppError> {
    if !path.try_exists().map_err(|e| {
        AppError::storage(format!(
            "Failed to inspect receive path {}: {e}",
            path.display()
        ))
    })? {
        return Ok(path.to_path_buf());
    }
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let ext = path.extension().and_then(|e| e.to_str());
    let parent = path.parent().unwrap_or(Path::new("."));

    for i in 1..=9999 {
        let new_name = match ext {
            Some(e) => format!("{} ({}).{}", stem, i, e),
            None => format!("{} ({})", stem, i),
        };
        let candidate = parent.join(&new_name);
        if !candidate.try_exists().map_err(|e| {
            AppError::storage(format!(
                "Failed to inspect receive path {}: {e}",
                candidate.display()
            ))
        })? {
            return Ok(candidate);
        }
    }
    Err(AppError::storage(format!(
        "Could not choose a unique destination for {}",
        path.display()
    )))
}

#[cfg(any(
    target_os = "windows",
    target_os = "linux",
    target_os = "macos",
    target_os = "android"
))]
fn format_size(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{} B", bytes)
    } else if bytes < 1024 * 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    } else if bytes < 1024 * 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{:.1} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    }
}

#[cfg(not(target_os = "android"))]
fn dirs_next_downloads() -> String {
    if let Some(user_dirs) = directories::UserDirs::new() {
        if let Some(downloads) = user_dirs.download_dir() {
            return downloads.to_string_lossy().to_string();
        }
        // Linux fallback: ~/Downloads if XDG_DOWNLOAD_DIR isn't set
        // (xdg-user-dirs isn't installed on minimal distros like Arch)
        let fallback = user_dirs.home_dir().join("Downloads");
        crate::logging::debug_on_err(
            std::fs::create_dir_all(&fallback),
            "create the fallback Downloads folder",
        );
        return fallback.to_string_lossy().to_string();
    }
    // Last resort: HOME env var (current_dir is read-only inside AppImage mount)
    if let Ok(home) = std::env::var("HOME") {
        let fallback = std::path::PathBuf::from(home).join("Downloads");
        crate::logging::debug_on_err(
            std::fs::create_dir_all(&fallback),
            "create the fallback Downloads folder",
        );
        return fallback.to_string_lossy().to_string();
    }
    std::env::current_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| ".".to_string())
}

fn resolve_receive_base_dir(
    out_folder: &str,
    sort_by_date: bool,
    default_dir: Option<&Path>,
) -> Result<PathBuf, AppError> {
    let mut base_dir = if out_folder.is_empty() {
        if let Some(directory) = default_dir {
            directory.to_owned()
        } else {
            #[cfg(target_os = "android")]
            {
                return Err(AppError::storage("Android receive storage is unavailable"));
            }
            #[cfg(not(target_os = "android"))]
            {
                PathBuf::from(dirs_next_downloads())
            }
        }
    } else {
        PathBuf::from(out_folder)
    };

    if sort_by_date {
        let date_folder = chrono::Local::now().format("%d.%m.%Y").to_string();
        base_dir = base_dir.join(date_folder);
    }

    Ok(base_dir)
}

#[cfg(test)]
mod tests {
    use super::{
        AppError, Connection, MAX_BATCH_FILES, MAX_CONTROL_FRAME_BYTES, MAX_TEXT_BYTES, Message,
        receive_batch, receive_file, validate_message,
    };
    use std::net::Ipv4Addr;
    use std::path::{Path, PathBuf};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    async fn tcp_pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .expect("bind loopback listener");
        let address = listener.local_addr().expect("read listener address");
        let (client, accepted) = tokio::join!(TcpStream::connect(address), listener.accept());
        (
            client.expect("connect loopback client"),
            accepted.expect("accept loopback client").0,
        )
    }

    #[tokio::test(flavor = "current_thread")]
    #[cfg(windows)]
    async fn tailnet_session_without_current_route_rejects_io() {
        let (stream, _peer) = tcp_pair().await;
        let mut connection = Connection::from_stream(stream);
        connection.tailnet_route = Some((Ipv4Addr::new(100, 64, 1, 1), None));
        assert!(connection.send_message(&Message::Done).await.is_err());
        assert!(connection.recv_message().await.is_err());
        assert!(connection.recv_raw(&mut [0; 8]).await.is_err());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn discovery_requires_landrop_application_response() {
        for app in ["LanDrop", "OtherService"] {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let address = listener.local_addr().unwrap();
            let remote_uuid = [2; 16];
            let server = async {
                let (stream, _) = listener.accept().await.unwrap();
                let (connection, _) = Connection::from_incoming(stream, &remote_uuid)
                    .await
                    .unwrap();
                assert!(matches!(
                    connection.recv_message().await.unwrap(),
                    Some(Message::Discover)
                ));
                connection
                    .send_message(&Message::Identity {
                        app: app.into(),
                        alias: "Colleague".into(),
                        device_type: "desktop".into(),
                        caps: vec!["ack".into(), "chat2".into()],
                    })
                    .await
                    .unwrap();
            };
            let (result, ()) = tokio::join!(super::probe_peer_info_at(address, &[1; 16]), server);
            if app == "LanDrop" {
                let info = result.unwrap();
                assert_eq!(info.id, uuid::Uuid::from_bytes(remote_uuid).to_string());
                assert_eq!(info.alias, "Colleague");
                assert_eq!(info.device_type, "desktop");
                assert_eq!(info.caps, vec!["ack", "chat2"]);
            } else {
                assert!(result.is_err());
            }
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn discovery_rejects_uuid_only_services() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = async {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut sender = [0; 16];
            stream.read_exact(&mut sender).await.unwrap();
            stream.write_all(&[2; 16]).await.unwrap();
        };
        let (result, ()) = tokio::join!(super::probe_peer_info_at(address, &[1; 16]), server);
        assert!(result.is_err());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn verified_connection_is_reused_for_text_payload() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let (connection, _) = Connection::from_incoming(stream, &[2; 16]).await.unwrap();
            assert!(
                matches!(connection.recv_message().await.unwrap(), Some(Message::Text { text, id: None, .. }) if text == "hello over the selected route")
            );
            assert!(matches!(
                connection.recv_message().await.unwrap(),
                Some(Message::Done)
            ));
        };
        let client = async {
            let connection = super::connect_at(address, &[1; 16], &[2; 16])
                .await
                .unwrap();
            let status = super::send_text_on_connection(
                &connection,
                "hello over the selected route",
                &super::UnitMeta::default(),
            )
            .await
            .unwrap();
            assert_eq!(status, super::SendStatus::Sent);
        };
        tokio::join!(server, client);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn verified_connection_sends_and_receives_a_complete_file_batch() {
        let source = test_directory("route-source");
        let destination = test_directory("route-destination");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::create_dir_all(&destination).unwrap();
        let source_file = source.join("hello.txt");
        std::fs::write(&source_file, b"file payload over selected route").unwrap();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let (connection, _) = Connection::from_incoming(stream, &[2; 16]).await.unwrap();
            let Some(Message::Batch { count, .. }) = connection.recv_message().await.unwrap()
            else {
                panic!("expected file batch");
            };
            let files = receive_batch(&connection, count, destination.to_str().unwrap(), false)
                .await
                .unwrap();
            assert_eq!(files.len(), 1);
            assert_eq!(
                std::fs::read(&files[0].1).unwrap(),
                b"file payload over selected route"
            );
        };
        let client = async {
            super::send_files_on_connection(
                &[source_file.to_string_lossy().into_owned()],
                &super::UnitMeta::default(),
                super::ProgressSink::default(),
                super::connect_at(address, &[1; 16], &[2; 16]),
            )
            .await
            .unwrap();
        };
        tokio::join!(server, client);
        std::fs::remove_dir_all(source).unwrap();
        std::fs::remove_dir_all(destination).unwrap();
    }

    fn v2_meta(id: &str) -> super::UnitMeta {
        super::UnitMeta {
            id: Some(id.into()),
            reply_to: Some("earlier".into()),
            reply_preview: Some("the earlier message".into()),
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn v2_text_is_acknowledged_as_delivered() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let (connection, _) = Connection::from_incoming(stream, &[2; 16]).await.unwrap();
            let Some(Message::Text {
                text,
                id: Some(id),
                reply_to,
                reply_preview,
                sent_at,
            }) = connection.recv_message().await.unwrap()
            else {
                panic!("expected v2 text");
            };
            assert_eq!(text, "hello");
            assert_eq!(reply_to.as_deref(), Some("earlier"));
            assert_eq!(reply_preview.as_deref(), Some("the earlier message"));
            assert!(sent_at.is_some_and(|ms| ms > 1_600_000_000_000));
            super::send_ack(&connection, &id, Ok(())).await.unwrap();
            assert!(matches!(
                connection.recv_message().await.unwrap(),
                Some(Message::Done)
            ));
        };
        let client = async {
            let connection = super::connect_at(address, &[1; 16], &[2; 16])
                .await
                .unwrap();
            super::send_text_on_connection(&connection, "hello", &v2_meta("m-1")).await
        };
        let ((), status) = tokio::join!(server, client);
        assert_eq!(status.unwrap(), super::SendStatus::Delivered);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn legacy_receiver_closing_after_done_returns_sent_without_waiting() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        // Behaves like a 1.8.x receiver: reads the unit, never acks, closes.
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let (connection, _) = Connection::from_incoming(stream, &[2; 16]).await.unwrap();
            assert!(matches!(
                connection.recv_message().await.unwrap(),
                Some(Message::Text { .. })
            ));
            assert!(matches!(
                connection.recv_message().await.unwrap(),
                Some(Message::Done)
            ));
        };
        let client = async {
            let connection = super::connect_at(address, &[1; 16], &[2; 16])
                .await
                .unwrap();
            let started = std::time::Instant::now();
            let status =
                super::send_text_on_connection(&connection, "hello", &v2_meta("m-2")).await;
            (status, started.elapsed())
        };
        let ((), (status, elapsed)) = tokio::join!(server, client);
        assert_eq!(status.unwrap(), super::SendStatus::Sent);
        assert!(
            elapsed < std::time::Duration::from_secs(2),
            "EOF must not wait for the ack timeout: {elapsed:?}"
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn negative_ack_rejects_the_send_with_the_receiver_error() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let (connection, _) = Connection::from_incoming(stream, &[2; 16]).await.unwrap();
            let _ = connection.recv_message().await.unwrap();
            super::send_ack(&connection, "m-3", Err("Not enough disk space"))
                .await
                .unwrap();
            let _ = connection.recv_message().await;
        };
        let client = async {
            let connection = super::connect_at(address, &[1; 16], &[2; 16])
                .await
                .unwrap();
            super::send_text_on_connection(&connection, "hello", &v2_meta("m-3")).await
        };
        let ((), status) = tokio::join!(server, client);
        let error = status.unwrap_err();
        assert!(matches!(error, AppError::Rejected(_)), "{error:?}");
        assert_eq!(error.to_string(), "Not enough disk space");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn v2_batch_carries_its_id_and_is_acknowledged() {
        let source = test_directory("ack-source");
        let destination = test_directory("ack-destination");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::create_dir_all(&destination).unwrap();
        let source_file = source.join("photo.jpg");
        std::fs::write(&source_file, b"not really a jpeg").unwrap();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let (connection, _) = Connection::from_incoming(stream, &[2; 16]).await.unwrap();
            let Some(Message::Batch {
                count,
                id: Some(id),
                reply_to,
                reply_preview,
            }) = connection.recv_message().await.unwrap()
            else {
                panic!("expected v2 batch");
            };
            assert_eq!(reply_to.as_deref(), Some("earlier"));
            assert_eq!(reply_preview.as_deref(), Some("the earlier message"));
            let files = receive_batch(&connection, count, destination.to_str().unwrap(), false)
                .await
                .unwrap();
            assert_eq!(files.len(), 1);
            super::send_ack(&connection, &id, Ok(())).await.unwrap();
        };
        let paths = [source_file.to_string_lossy().into_owned()];
        let meta = v2_meta("m-4");
        let client = super::send_files_on_connection(
            &paths,
            &meta,
            super::ProgressSink::default(),
            super::connect_at(address, &[1; 16], &[2; 16]),
        );
        let ((), status) = tokio::join!(server, client);
        assert_eq!(status.unwrap(), super::SendStatus::Delivered);
        std::fs::remove_dir_all(source).unwrap();
        std::fs::remove_dir_all(destination).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn chat_event_round_trips_and_is_acknowledged() {
        use crate::lan::protocol::ChatEvent;

        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let (connection, _) = Connection::from_incoming(stream, &[2; 16]).await.unwrap();
            let Some(Message::Chat {
                kind,
                id,
                text,
                emoji,
            }) = connection.recv_message().await.unwrap()
            else {
                panic!("expected chat frame");
            };
            let event = ChatEvent::from_frame(&kind, id.clone(), text, emoji);
            super::send_ack(&connection, &id, Ok(())).await.unwrap();
            assert!(matches!(
                connection.recv_message().await.unwrap(),
                Some(Message::Done)
            ));
            event
        };
        let client = async {
            let connection = super::connect_at(address, &[1; 16], &[2; 16])
                .await
                .unwrap();
            super::send_chat_on_connection(
                &connection,
                ChatEvent::Edit {
                    id: "m-5".into(),
                    text: "corrected".into(),
                },
            )
            .await
        };
        let (event, status) = tokio::join!(server, client);
        assert_eq!(status.unwrap(), super::SendStatus::Delivered);
        assert_eq!(
            event,
            Some(ChatEvent::Edit {
                id: "m-5".into(),
                text: "corrected".into()
            })
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn cancelling_mid_file_rejects_with_cancelled_and_receiver_cleans_up() {
        let source = test_directory("cancel-source");
        let destination = test_directory("cancel-destination");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::create_dir_all(&destination).unwrap();
        let source_file = source.join("large.bin");
        // Sparse/lazily zeroed: large enough that it cannot finish before the
        // cancel lands, without writing it to disk first.
        std::fs::File::create(&source_file)
            .unwrap()
            .set_len(256 * 1024 * 1024)
            .unwrap();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let cancel = tokio_util::sync::CancellationToken::new();

        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let (connection, _) = Connection::from_incoming(stream, &[2; 16]).await.unwrap();
            let Some(Message::Batch { count, .. }) = connection.recv_message().await.unwrap()
            else {
                panic!("expected batch");
            };
            receive_batch(&connection, count, destination.to_str().unwrap(), false).await
        };
        let paths = [source_file.to_string_lossy().into_owned()];
        let meta = v2_meta("m-6");
        let client = super::with_cancel(
            Some(&cancel),
            super::send_files_on_connection(
                &paths,
                &meta,
                super::ProgressSink::default(),
                super::connect_at(address, &[1; 16], &[2; 16]),
            ),
        );
        // Cancel once the receiver has started writing the file.
        let canceller = async {
            loop {
                let receiving = std::fs::read_dir(&destination)
                    .unwrap()
                    .filter_map(Result::ok)
                    .any(|entry| entry.file_name().to_string_lossy().ends_with(".part"));
                if receiving {
                    cancel.cancel();
                    return;
                }
                tokio::time::sleep(std::time::Duration::from_millis(2)).await;
            }
        };
        let (received, sent, ()) = tokio::join!(server, client, canceller);
        let error = sent.unwrap_err();
        assert!(matches!(error, AppError::Cancelled), "{error:?}");
        // The frontend compares the rejection against this exact text.
        assert_eq!(error.to_string(), "cancelled");
        assert!(received.is_err(), "receiver must see the incomplete file");
        assert_no_partial_files(&destination);
        assert!(!destination.join("large.bin").exists());
        std::fs::remove_dir_all(source).unwrap();
        std::fs::remove_dir_all(destination).unwrap();
    }

    #[test]
    fn control_frames_are_encoded_as_one_length_prefixed_buffer() {
        let frame = super::encode_frame(&Message::Done).unwrap();
        let json = br#"{"type":"done"}"#;
        assert_eq!(&frame[..4], &(json.len() as u32).to_be_bytes());
        assert_eq!(&frame[4..], json);
    }

    fn test_directory(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!("landrop-transfer-{label}-{}", uuid::Uuid::new_v4()))
    }

    /// Write one length-prefixed control frame from the test client side.
    async fn write_frame(client: &mut TcpStream, msg: &Message) {
        let json = serde_json::to_vec(msg).expect("encode test frame");
        let len = u32::try_from(json.len()).expect("frame length fits u32");
        client
            .write_all(&len.to_be_bytes())
            .await
            .expect("write frame length");
        client.write_all(&json).await.expect("write frame payload");
    }

    fn assert_no_partial_files(directory: &Path) {
        let has_partial = std::fs::read_dir(directory)
            .expect("read test directory")
            .filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".part"));
        assert!(!has_partial, "partial receive file was not cleaned up");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn outgoing_handshake_rejects_unexpected_peer_uuid() {
        let (client, mut server) = tcp_pair().await;
        let my_uuid = [1u8; 16];
        let expected_peer_uuid = [2u8; 16];
        let unexpected_peer_uuid = [3u8; 16];

        let server_handshake = async {
            let mut received_uuid = [0u8; 16];
            server
                .read_exact(&mut received_uuid)
                .await
                .expect("read client identity");
            assert_eq!(received_uuid, my_uuid);
            server
                .write_all(&unexpected_peer_uuid)
                .await
                .expect("send server identity");
        };

        let (connection, ()) = tokio::join!(
            Connection::from_outgoing(client, &my_uuid, &expected_peer_uuid),
            server_handshake
        );
        let error = connection
            .err()
            .expect("identity mismatch should fail")
            .to_string();
        assert!(error.contains("Peer identity mismatch"), "{error}");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn truncated_control_payload_is_not_clean_eof() {
        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);

        let truncated_write = async {
            client
                .write_all(&10u32.to_be_bytes())
                .await
                .expect("write frame length");
            client
                .write_all(b"{}")
                .await
                .expect("write partial payload");
            client.shutdown().await.expect("close client stream");
        };

        let (message, ()) = tokio::join!(connection.recv_message(), truncated_write);
        let error = message
            .expect_err("truncated payload should fail")
            .to_string();
        assert!(error.contains("Truncated control frame payload"), "{error}");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn completed_receive_is_renamed_without_overwriting() {
        let directory = test_directory("complete");
        std::fs::create_dir_all(&directory).expect("create test directory");
        std::fs::write(directory.join("script.sh"), b"existing").expect("create existing file");

        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);
        let payload = b"received content";
        let folder = directory.to_string_lossy().into_owned();

        let send = async {
            client.write_all(payload).await.expect("write file payload");
            client.shutdown().await.expect("close client stream");
        };
        let receive = receive_file(
            &connection,
            "script.sh",
            payload.len() as u64,
            &folder,
            false,
            None,
        );

        let (received_path, ()) = tokio::join!(receive, send);
        let received_path = PathBuf::from(received_path.expect("receive complete file"));
        assert_eq!(
            received_path.file_name().and_then(|name| name.to_str()),
            Some("script (1).sh")
        );
        assert_eq!(
            std::fs::read(directory.join("script.sh")).expect("read original file"),
            b"existing"
        );
        assert_eq!(
            std::fs::read(&received_path).expect("read received file"),
            payload
        );
        assert_no_partial_files(&directory);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&received_path)
                .expect("read received permissions")
                .permissions()
                .mode();
            assert_eq!(mode & 0o111, 0, "received script became executable");
        }

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn interrupted_receive_removes_partial_file() {
        let directory = test_directory("interrupted");
        std::fs::create_dir_all(&directory).expect("create test directory");

        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);
        let payload = b"short";
        let folder = directory.to_string_lossy().into_owned();

        let send = async {
            client
                .write_all(payload)
                .await
                .expect("write partial payload");
            client.shutdown().await.expect("close client stream");
        };
        let receive = receive_file(
            &connection,
            "incomplete.bin",
            (payload.len() + 10) as u64,
            &folder,
            false,
            None,
        );

        let (received_path, ()) = tokio::join!(receive, send);
        let error = received_path
            .expect_err("interrupted receive should fail")
            .to_string();
        assert!(error.contains("before the file was complete"), "{error}");
        assert!(!directory.join("incomplete.bin").exists());
        assert_no_partial_files(&directory);

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "current_thread")]
    async fn symlinked_receive_parent_cannot_escape_root() {
        use std::os::unix::fs::symlink;

        let directory = test_directory("symlink-root");
        let outside = test_directory("symlink-outside");
        std::fs::create_dir_all(&directory).expect("create receive root");
        std::fs::create_dir_all(&outside).expect("create outside directory");
        symlink(&outside, directory.join("escape")).expect("create escaping symlink");

        let (_client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);
        let folder = directory.to_string_lossy().into_owned();
        let result = receive_file(
            &connection,
            "escape/nested/file.bin",
            0,
            &folder,
            false,
            None,
        )
        .await;

        let error = result
            .expect_err("escaping symlink should be rejected")
            .to_string();
        assert!(error.contains("escapes the configured root"), "{error}");
        assert!(
            !outside.join("nested").exists(),
            "receive created directories outside the configured root"
        );

        std::fs::remove_dir_all(directory).expect("remove receive root");
        std::fs::remove_dir_all(outside).expect("remove outside directory");
    }

    #[test]
    fn deduplicates_existing_destination_names() {
        use super::deduplicate_path;

        let directory = test_directory("dedup");
        std::fs::create_dir_all(&directory).expect("create test directory");

        // Free name is returned unchanged.
        let free = directory.join("report.pdf");
        assert_eq!(deduplicate_path(&free).expect("free name"), free);

        // First collision becomes "report (1).pdf", then "report (2).pdf".
        std::fs::write(&free, b"a").expect("create collision");
        assert_eq!(
            deduplicate_path(&free)
                .expect("first dedup")
                .file_name()
                .and_then(|n| n.to_str()),
            Some("report (1).pdf")
        );
        std::fs::write(directory.join("report (1).pdf"), b"b").expect("create collision 2");
        assert_eq!(
            deduplicate_path(&free)
                .expect("second dedup")
                .file_name()
                .and_then(|n| n.to_str()),
            Some("report (2).pdf")
        );

        // Extensionless names keep the bare " (n)" suffix.
        let bare = directory.join("LICENSE");
        std::fs::write(&bare, b"c").expect("create bare collision");
        assert_eq!(
            deduplicate_path(&bare)
                .expect("bare dedup")
                .file_name()
                .and_then(|n| n.to_str()),
            Some("LICENSE (1)")
        );

        // Multi-dot names only replace the final extension segment.
        let tarball = directory.join("archive.tar.gz");
        std::fs::write(&tarball, b"d").expect("create tarball collision");
        assert_eq!(
            deduplicate_path(&tarball)
                .expect("tarball dedup")
                .file_name()
                .and_then(|n| n.to_str()),
            Some("archive.tar (1).gz")
        );

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[test]
    fn resolves_receive_base_dir_with_and_without_date_folder() {
        use super::resolve_receive_base_dir;

        let root = test_directory("base-dir");
        let folder = root.to_string_lossy().into_owned();

        assert_eq!(
            resolve_receive_base_dir(&folder, false, None).unwrap(),
            root
        );

        let dated = resolve_receive_base_dir(&folder, true, None).unwrap();
        assert_eq!(dated.parent(), Some(root.as_path()));
        let date_folder = dated
            .file_name()
            .and_then(|n| n.to_str())
            .expect("date folder name");
        // dd.mm.yyyy
        assert_eq!(date_folder.len(), 10);
        let parts: Vec<&str> = date_folder.split('.').collect();
        assert_eq!(parts.len(), 3);
        assert!(parts[0].len() == 2 && parts[0].chars().all(|c| c.is_ascii_digit()));
        assert!(parts[1].len() == 2 && parts[1].chars().all(|c| c.is_ascii_digit()));
        assert!(parts[2].len() == 4 && parts[2].chars().all(|c| c.is_ascii_digit()));

        // An empty folder falls back to the platform Downloads directory.
        #[cfg(not(target_os = "android"))]
        assert!(
            !resolve_receive_base_dir("", false, None)
                .unwrap()
                .as_os_str()
                .is_empty()
        );
        let private = root.join("files").join("received");
        assert_eq!(
            resolve_receive_base_dir("", false, Some(&private)).unwrap(),
            private
        );
        assert_eq!(
            resolve_receive_base_dir(&folder, false, Some(&private)).unwrap(),
            root
        );
    }

    #[test]
    fn progress_throttle_emits_on_time_or_percent_steps() {
        use super::ProgressThrottle;

        let mut throttle = ProgressThrottle::new(1_000_000);
        // First call has no previous emit: always due.
        assert!(throttle.should_emit(0));
        // A tiny step right after is neither 100 ms old nor 1% of the total.
        assert!(!throttle.should_emit(1));
        // Crossing 1% (10_000 bytes) emits regardless of elapsed time.
        assert!(throttle.should_emit(10_001));

        // A zero-byte total must not divide by zero and must stay emit-capable.
        let mut empty = ProgressThrottle::new(0);
        assert!(empty.should_emit(0));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn receives_batch_with_directory_markers() {
        let directory = test_directory("batch-happy");
        std::fs::create_dir_all(&directory).expect("create test directory");
        let folder = directory.to_string_lossy().into_owned();

        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);

        let send = async {
            // Item 1 arrives inside a folder, item 2 is a loose file.
            write_frame(
                &mut client,
                &Message::Dir {
                    name: "docs".into(),
                },
            )
            .await;
            write_frame(
                &mut client,
                &Message::File {
                    name: "docs/a.txt".into(),
                    size: 5,
                },
            )
            .await;
            client.write_all(b"hello").await.expect("write a.txt body");
            write_frame(
                &mut client,
                &Message::File {
                    name: "b.txt".into(),
                    size: 3,
                },
            )
            .await;
            client.write_all(b"abc").await.expect("write b.txt body");
            write_frame(&mut client, &Message::Done).await;
            client.shutdown().await.expect("close client stream");
        };

        let (files, ()) = tokio::join!(receive_batch(&connection, 2, &folder, false), send);
        let files = files.expect("batch receive succeeds");

        assert_eq!(files.len(), 2);
        assert_eq!(files[0].0, "docs/a.txt");
        assert_eq!(files[0].2, 5);
        assert_eq!(files[1].0, "b.txt");
        assert_eq!(files[1].2, 3);
        assert_eq!(
            std::fs::read(directory.join("docs").join("a.txt")).expect("read nested file"),
            b"hello"
        );
        assert_eq!(
            std::fs::read(directory.join("b.txt")).expect("read loose file"),
            b"abc"
        );
        assert_no_partial_files(&directory);

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn batch_rejects_early_done() {
        let directory = test_directory("batch-early-done");
        std::fs::create_dir_all(&directory).expect("create test directory");
        let folder = directory.to_string_lossy().into_owned();

        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);

        let send = async {
            write_frame(
                &mut client,
                &Message::File {
                    name: "only.txt".into(),
                    size: 2,
                },
            )
            .await;
            client.write_all(b"ok").await.expect("write body");
            // Promised two files, terminates after one.
            write_frame(&mut client, &Message::Done).await;
            client.shutdown().await.expect("close client stream");
        };

        let (result, ()) = tokio::join!(receive_batch(&connection, 2, &folder, false), send);
        let error = result
            .expect_err("early Done must fail the batch")
            .to_string();
        assert!(
            error.contains("Batch ended early after 1 of 2 files"),
            "{error}"
        );
        assert_no_partial_files(&directory);

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn batch_rejects_unexpected_message_kind() {
        let directory = test_directory("batch-wrong-kind");
        std::fs::create_dir_all(&directory).expect("create test directory");
        let folder = directory.to_string_lossy().into_owned();

        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);

        let send = async {
            write_frame(
                &mut client,
                &Message::Text {
                    text: "not a file".into(),
                    id: None,
                    reply_to: None,
                    reply_preview: None,
                    sent_at: None,
                },
            )
            .await;
            client.shutdown().await.expect("close client stream");
        };

        let (result, ()) = tokio::join!(receive_batch(&connection, 1, &folder, false), send);
        let error = result
            .expect_err("a text frame is not a batch item")
            .to_string();
        assert!(
            error.contains("Unexpected text message in batch"),
            "{error}"
        );

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn batch_requires_a_done_terminator() {
        let directory = test_directory("batch-no-done");
        std::fs::create_dir_all(&directory).expect("create test directory");
        let folder = directory.to_string_lossy().into_owned();

        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);

        let send = async {
            write_frame(
                &mut client,
                &Message::File {
                    name: "one.txt".into(),
                    size: 1,
                },
            )
            .await;
            client.write_all(b"x").await.expect("write body");
            // Wrong terminator.
            write_frame(
                &mut client,
                &Message::Text {
                    text: "bye".into(),
                    id: None,
                    reply_to: None,
                    reply_preview: None,
                    sent_at: None,
                },
            )
            .await;
            client.shutdown().await.expect("close client stream");
        };

        let (result, ()) = tokio::join!(receive_batch(&connection, 1, &folder, false), send);
        let error = result.expect_err("batch must end with Done").to_string();
        assert!(error.contains("Expected batch completion"), "{error}");

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn accepts_a_frame_of_exactly_the_maximum_length() {
        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);

        let send = async {
            let len = u32::try_from(MAX_CONTROL_FRAME_BYTES).expect("max fits u32");
            client
                .write_all(&len.to_be_bytes())
                .await
                .expect("write frame length");
            client
                .write_all(&vec![b'x'; MAX_CONTROL_FRAME_BYTES])
                .await
                .expect("write frame payload");
            client.shutdown().await.expect("close client stream");
        };

        let (message, ()) = tokio::join!(connection.recv_message(), send);
        // The length is accepted (not "too large"); the payload then fails to parse.
        let error = message.expect_err("payload is not valid JSON").to_string();
        assert!(error.contains("Invalid control message"), "{error}");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn rejects_a_frame_one_byte_over_the_maximum() {
        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);

        let send = async {
            let len = u32::try_from(MAX_CONTROL_FRAME_BYTES + 1).expect("max + 1 fits u32");
            client
                .write_all(&len.to_be_bytes())
                .await
                .expect("write frame length");
            client.shutdown().await.expect("close client stream");
        };

        let (message, ()) = tokio::join!(connection.recv_message(), send);
        let error = message
            .expect_err("oversized frame must be rejected")
            .to_string();
        assert!(error.contains("Control message too large"), "{error}");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn clean_eof_before_any_frame_is_not_an_error() {
        // Guards the discovery-probe case: a peer that connects and closes
        // without sending a control frame is a probe, not a failed transfer.
        let (client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);
        drop(client);

        let message = connection.recv_message().await.expect("clean EOF is Ok");
        assert!(message.is_none());
    }

    fn part_files_in(directory: &Path) -> Vec<PathBuf> {
        std::fs::read_dir(directory)
            .map(|entries| {
                entries
                    .filter_map(Result::ok)
                    .map(|entry| entry.path())
                    .filter(|path| path.to_string_lossy().ends_with(".part"))
                    .collect()
            })
            .unwrap_or_default()
    }

    /// The paused clock fires timers on a 1 ms wheel, so "exactly at the
    /// timeout" means within a few ticks after it, never before.
    fn assert_within_a_tick(elapsed: std::time::Duration, expected: std::time::Duration) {
        let slack = std::time::Duration::from_millis(10);
        assert!(
            elapsed >= expected && elapsed <= expected + slack,
            "expected {expected:?}, took {elapsed:?}"
        );
    }

    /// Poll (in real time) until `ready` holds, for at most two seconds.
    async fn eventually(mut ready: impl FnMut() -> bool) -> bool {
        for _ in 0..400 {
            if ready() {
                return true;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        ready()
    }

    // ── Minimum progress on file bodies ──

    #[test]
    fn stall_detector_requires_minimum_progress_in_every_window() {
        use super::{FILE_PROGRESS_WINDOW, MIN_FILE_BYTES_PER_WINDOW, StallDetector};
        let start = tokio::time::Instant::now();
        let second = std::time::Duration::from_secs(1);

        // A steady stream at exactly the minimum rate is never dropped.
        let mut steady = StallDetector::new(start);
        let mut now = start;
        for _ in 0..10 {
            assert_eq!(steady.deadline(), now + FILE_PROGRESS_WINDOW);
            steady.add(MIN_FILE_BYTES_PER_WINDOW);
            assert!(steady.check(now + second).is_ok(), "mid-window");
            now += FILE_PROGRESS_WINDOW;
            assert!(steady.check(now).is_ok(), "window met its minimum");
        }

        // One byte every 29 s (the old 120 s idle timeout never fired).
        let mut drip = StallDetector::new(start);
        drip.add(1);
        assert!(drip.check(start + second * 29).is_ok());
        drip.add(1);
        let error = drip.check(start + second * 58).unwrap_err().to_string();
        assert!(error.contains("stalled"), "{error}");

        // Silence: the window ends with nothing received.
        let mut silent = StallDetector::new(start);
        assert!(silent.check(start + FILE_PROGRESS_WINDOW).is_err());

        // A burst does not buy silence in the following window.
        let mut burst = StallDetector::new(start);
        burst.add(MIN_FILE_BYTES_PER_WINDOW * 1000);
        assert!(burst.check(start + FILE_PROGRESS_WINDOW).is_ok());
        assert!(burst.check(start + FILE_PROGRESS_WINDOW * 2).is_err());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn silent_file_body_is_dropped_after_one_progress_window() {
        let directory = test_directory("stall-silent");
        std::fs::create_dir_all(&directory).unwrap();
        let folder = directory.to_string_lossy().into_owned();
        // The sender announces a file, keeps the socket open and sends nothing.
        let (_client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);

        tokio::time::pause();
        let started = tokio::time::Instant::now();
        let error = receive_file(&connection, "big.bin", 8 << 20, &folder, false, None)
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("stalled"), "{error}");
        assert_within_a_tick(started.elapsed(), super::FILE_PROGRESS_WINDOW);
        assert_no_partial_files(&directory);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn dripping_file_body_is_dropped() {
        let directory = test_directory("stall-drip");
        std::fs::create_dir_all(&directory).unwrap();
        let folder = directory.to_string_lossy().into_owned();
        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);

        tokio::time::pause();
        // One byte every 20 s: never idle for the old 120 s read timeout.
        let drip = async {
            for _ in 0..12 {
                if client.write_all(&[0]).await.is_err() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_secs(20)).await;
            }
        };
        let receive = receive_file(&connection, "drip.bin", 8 << 20, &folder, false, None);
        let (result, ()) = tokio::join!(receive, drip);
        let error = result.unwrap_err().to_string();
        assert!(error.contains("stalled"), "{error}");
        assert_no_partial_files(&directory);
        std::fs::remove_dir_all(directory).unwrap();
    }

    // ── Part files ──

    #[tokio::test(flavor = "current_thread")]
    async fn dropping_a_receive_in_flight_removes_its_part_file() {
        let directory = test_directory("drop-part");
        std::fs::create_dir_all(&directory).unwrap();
        let folder = directory.to_string_lossy().into_owned();
        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);
        client.write_all(&[7u8; 4096]).await.unwrap();
        {
            let receive = receive_file(
                &connection,
                "album/movie.mkv",
                8 << 20,
                &folder,
                false,
                None,
            );
            tokio::pin!(receive);
            let mut started = false;
            for _ in 0..400 {
                tokio::select! {
                    biased;
                    result = &mut receive => panic!("receive ended early: {result:?}"),
                    () = tokio::time::sleep(std::time::Duration::from_millis(5)) => {}
                }
                if !part_files_in(&directory).is_empty()
                    || !part_files_in(&directory.join("album")).is_empty()
                {
                    started = true;
                    break;
                }
            }
            assert!(started, "the receive never created its part file");
            // Part files live in the receive root, where the startup sweep looks,
            // not in a nested folder of the transfer.
            assert_eq!(part_files_in(&directory).len(), 1);
            assert!(part_files_in(&directory.join("album")).is_empty());
            // Dropped here: the app quits, or the session is cancelled.
        }
        assert!(
            eventually(|| part_files_in(&directory).is_empty()).await,
            "an abandoned receive left its part file behind"
        );
        assert!(!directory.join("album").join("movie.mkv").exists());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn only_exact_part_file_names_are_recognised() {
        use super::{is_date_folder_name, is_part_file_name};
        assert!(is_part_file_name(
            ".landrop-550e8400-e29b-41d4-a716-446655440000.part"
        ));
        for other in [
            "landrop-550e8400-e29b-41d4-a716-446655440000.part",
            ".landrop-550e8400-e29b-41d4-a716-446655440000.part.txt",
            ".landrop-550E8400-E29B-41D4-A716-446655440000.part",
            ".landrop-550e8400e29b41d4a716446655440000.part",
            ".landrop-{550e8400-e29b-41d4-a716-446655440000}.part",
            ".landrop-.part",
            ".landrop-notes.part",
            "movie.part",
            ".landrop-550e8400-e29b-41d4-a716-446655440000",
            "",
        ] {
            assert!(!is_part_file_name(other), "{other}");
        }
        assert!(is_date_folder_name("08.12.2026"));
        for other in [
            "8.12.2026",
            "08-12-2026",
            "08.12.26",
            "aa.bb.cccc",
            "08.12.20260",
            "",
        ] {
            assert!(!is_date_folder_name(other), "{other}");
        }
    }

    #[test]
    fn startup_sweep_removes_stale_part_files_and_nothing_else() {
        use std::time::{Duration, SystemTime};
        let root = test_directory("sweep");
        let dated = root.join("08.12.2026");
        let album = root.join("album");
        std::fs::create_dir_all(&dated).unwrap();
        std::fs::create_dir_all(&album).unwrap();
        let started = SystemTime::now();
        let part = |n: u8| format!(".landrop-550e8400-e29b-41d4-a716-4466554400{n:02}.part");
        let write = |path: &Path, age: Option<Duration>| {
            std::fs::write(path, b"partial").unwrap();
            if let Some(age) = age {
                std::fs::File::options()
                    .write(true)
                    .open(path)
                    .unwrap()
                    .set_modified(started - age)
                    .unwrap();
            }
        };
        let hour = Duration::from_secs(3600);

        // Left behind by an earlier run: in the root and in a date subfolder.
        write(&root.join(part(1)), Some(hour));
        write(&dated.join(part(2)), Some(hour));
        // Created after this run started: an in-flight receive.
        std::thread::sleep(Duration::from_millis(20));
        write(&root.join(part(3)), None);
        // Never touched: other names, other folders, directories.
        write(&root.join("holiday.part"), Some(hour));
        write(&root.join(".landrop-notes.part"), Some(hour));
        write(&root.join("report.pdf"), Some(hour));
        write(&album.join(part(4)), Some(hour));
        std::fs::create_dir_all(root.join(part(5))).unwrap();

        let removed = super::sweep_stale_part_files(&[root.clone(), root.clone()], started);
        assert_eq!(removed, 2);
        assert!(!root.join(part(1)).exists());
        assert!(!dated.join(part(2)).exists());
        assert!(
            root.join(part(3)).exists(),
            "an in-flight part file survives"
        );
        assert!(root.join("holiday.part").exists());
        assert!(root.join(".landrop-notes.part").exists());
        assert!(root.join("report.pdf").exists());
        assert!(
            album.join(part(4)).exists(),
            "only roots and date folders are swept"
        );
        assert!(root.join(part(5)).is_dir());
        // A root that does not exist is not an error.
        assert_eq!(
            super::sweep_stale_part_files(&[root.join("missing")], started),
            0
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    // ── One unit per session, bounded events ──

    #[test]
    fn received_file_lists_are_capped_but_counted_in_full() {
        let mut files = super::ReceivedFiles::default();
        assert!(files.is_empty());
        for index in 0..super::MAX_EVENT_FILES + 50 {
            files.push(format!("f{index}"), format!("/tmp/f{index}"), 1);
        }
        assert_eq!(files.listed().len(), super::MAX_EVENT_FILES);
        assert_eq!(files.listed()[0].0, "f0");
        assert_eq!(files.total() as usize, super::MAX_EVENT_FILES + 50);
        assert!(!files.is_empty());
    }

    fn text_frame(text: &str) -> Message {
        Message::Text {
            text: text.into(),
            id: None,
            reply_to: None,
            reply_preview: None,
            sent_at: None,
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_session_ends_after_its_unit() {
        // `done` ends the session.
        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);
        write_frame(&mut client, &Message::Done).await;
        assert!(super::expect_unit_end(&connection, false).await.is_ok());

        // A second unit on the same session is refused.
        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);
        write_frame(&mut client, &text_frame("again")).await;
        let error = super::expect_unit_end(&connection, true)
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("text"), "{error}");
        assert!(error.contains("one unit"), "{error}");

        // A clean close is accepted only where legacy text senders need it.
        let (client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);
        drop(client);
        assert!(super::expect_unit_end(&connection, true).await.is_ok());
        let (client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);
        drop(client);
        assert!(super::expect_unit_end(&connection, false).await.is_err());
    }

    // ── Acknowledgements ──

    #[tokio::test(flavor = "current_thread")]
    async fn ack_capable_peer_that_never_acknowledges_fails_the_send_at_the_timeout() {
        // The peer reads nothing and never answers, but keeps the socket open.
        let (client, _server) = tcp_pair().await;
        let connection = Connection::from_stream(client);
        connection.mark_ack_capable();
        tokio::time::pause();
        let started = tokio::time::Instant::now();
        let result = super::send_text_on_connection(&connection, "hello", &v2_meta("m-7")).await;
        let error = result.unwrap_err();
        assert!(matches!(error, AppError::DeliveryUnconfirmed), "{error:?}");
        assert_eq!(error.to_string(), "Delivery was not confirmed");
        assert_within_a_tick(started.elapsed(), super::ACK_TIMEOUT);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn legacy_peer_that_never_acknowledges_still_reports_sent_at_the_timeout() {
        let (client, _server) = tcp_pair().await;
        let connection = Connection::from_stream(client);
        tokio::time::pause();
        let started = tokio::time::Instant::now();
        let result = super::send_text_on_connection(&connection, "hello", &v2_meta("m-8")).await;
        assert_eq!(result.unwrap(), super::SendStatus::Sent);
        assert_within_a_tick(started.elapsed(), super::ACK_TIMEOUT);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn ack_capable_peer_closing_without_an_ack_fails_the_send() {
        use crate::lan::protocol::ChatEvent;
        for kind in ["text", "chat"] {
            let (client, mut server) = tcp_pair().await;
            let connection = Connection::from_stream(client);
            connection.mark_ack_capable();
            // Reads the unit, then closes without acknowledging it.
            let peer = async {
                let mut sink = Vec::new();
                let _ = tokio::time::timeout(
                    std::time::Duration::from_millis(200),
                    server.read_to_end(&mut sink),
                )
                .await;
                drop(server);
            };
            let send = async {
                if kind == "text" {
                    super::send_text_on_connection(&connection, "hello", &v2_meta("m-9")).await
                } else {
                    super::send_chat_on_connection(
                        &connection,
                        ChatEvent::Delete { id: "m-9".into() },
                    )
                    .await
                }
            };
            let (result, ()) = tokio::join!(send, peer);
            assert!(
                matches!(result.unwrap_err(), AppError::DeliveryUnconfirmed),
                "{kind}"
            );
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn receiver_acknowledges_only_units_whose_event_was_delivered() {
        for (emitted, expect_ok) in [(Ok(()), true), (Err("webview is gone"), false)] {
            let (mut client, server) = tcp_pair().await;
            let connection = Connection::from_stream(server);
            let outcome = super::ack_committed_unit(&connection, Some("m-10"), emitted).await;
            assert_eq!(outcome.is_ok(), expect_ok);
            drop(connection);
            let mut raw = Vec::new();
            client.read_to_end(&mut raw).await.unwrap();
            let Message::Ack { id, ok, error } = serde_json::from_slice(&raw[4..]).unwrap() else {
                panic!("expected an ack frame");
            };
            assert_eq!(id, "m-10");
            assert_eq!(ok, expect_ok);
            if !expect_ok {
                // The local failure detail is logged, never sent to the peer.
                let error = error.unwrap();
                assert!(!error.contains("webview"), "{error}");
                assert!(outcome.unwrap_err().to_string().contains("webview is gone"));
            }
        }
        // A unit without an id (1.8.x sender) gets no frame at all.
        let (mut client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);
        assert!(
            super::ack_committed_unit(&connection, None, Err("failed"))
                .await
                .is_err()
        );
        drop(connection);
        let mut raw = Vec::new();
        client.read_to_end(&mut raw).await.unwrap();
        assert!(raw.is_empty());
    }

    #[test]
    fn negative_acknowledgements_carry_a_category_never_local_detail() {
        use super::nack_reason;
        let disk = AppError::DiskFull {
            needed: "4.2 GB".into(),
            available: "1.1 GB".into(),
        };
        assert_eq!(nack_reason(&disk), "not enough disk space");
        for storage in [
            r"Failed to create receive directory C:\Users\ann\Downloads\LanDrop: Access is denied.",
            r"Failed to resolve receive directory C:\Users\ann\Downloads: not found",
            r"Failed to inspect receive directory C:\Users\ann\Downloads\a: denied",
            "Receive directory escapes the configured root",
            "Receive path has no parent directory",
            "Receive path has no existing ancestor",
            "Path traversal detected",
            r"Failed to create partial receive file D:\Inbox\.landrop-x.part: denied",
            "Failed to allocate a unique partial receive file",
            "Failed to write received file: There is not enough space on the disk.",
            "Failed to flush received file: I/O error",
            r"Failed to finalize received file C:\Users\ann\Downloads\tax.pdf: Access is denied.",
            r"Failed to inspect receive path C:\Users\ann\Downloads\tax.pdf: denied",
            r"Could not choose a unique destination for C:\Users\ann\Downloads\tax.pdf",
            "Android receive storage is unavailable",
            "File size exceeds supported disk-space accounting",
            "Failed to check disk space: task failed",
        ] {
            let error = AppError::storage(storage);
            assert_eq!(nack_reason(&error), "could not write file", "{storage}");
            // Naming the step around the error does not change its category.
            assert_eq!(
                nack_reason(&error.context("Batch receive error")),
                "could not write file",
                "{storage}"
            );
        }
        for network in [
            AppError::protocol("Peer closed the connection before the file was complete"),
            AppError::timeout("File transfer stalled: 12 bytes in 30 s"),
            AppError::protocol("Batch ended early after 1 of 2 files"),
            AppError::timeout("Timed out waiting for a control message"),
            AppError::io(
                "Failed to receive file data",
                std::io::Error::from(std::io::ErrorKind::ConnectionReset),
            ),
            AppError::connection("Tailscale route changed; reconnect before sending again"),
            AppError::internal("anything else"),
        ] {
            assert_eq!(
                nack_reason(&network),
                "transfer was interrupted",
                "{network}"
            );
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_receive_folder_that_cannot_be_used_is_a_storage_error() {
        let directory = test_directory("storage-error");
        std::fs::create_dir_all(&directory).unwrap();
        // The configured folder lies below a regular file.
        let blocker = directory.join("not-a-folder");
        std::fs::write(&blocker, b"x").unwrap();
        let folder = blocker.join("inbox").to_string_lossy().into_owned();
        let (_client, server) = tcp_pair().await;
        let connection = Connection::from_stream(server);

        let error = receive_file(&connection, "a.txt", 1, &folder, false, None)
            .await
            .unwrap_err();
        assert!(matches!(error, AppError::Storage(_)), "{error:?}");
        let text = error.to_string();
        assert!(
            text.starts_with("Failed to create receive directory"),
            "{text}"
        );
        // The local log names the folder; the sender only gets a category.
        assert!(text.contains("not-a-folder"), "{text}");
        assert_eq!(super::nack_reason(&error), "could not write file");
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn disk_space_check_tells_a_full_disk_from_a_size_it_cannot_account_for() {
        use super::{check_disk_space, nack_reason};
        let directory = test_directory("disk-space");
        std::fs::create_dir_all(&directory).unwrap();
        let target = directory.join("file.bin");
        assert!(check_disk_space(&target, 1).is_ok());

        // More than any volume holds.
        #[cfg(any(
            target_os = "windows",
            target_os = "linux",
            target_os = "macos",
            target_os = "android"
        ))]
        {
            let error = check_disk_space(&target, u64::MAX / 2).unwrap_err();
            assert!(matches!(error, AppError::DiskFull { .. }), "{error:?}");
            let text = error.to_string();
            assert!(text.starts_with("Not enough disk space. Need "), "{text}");
            assert!(text.ends_with(" available"), "{text}");
            assert_eq!(nack_reason(&error), "not enough disk space");
        }

        // The reserve cannot even be added to the size.
        let error = check_disk_space(&target, u64::MAX).unwrap_err();
        assert!(matches!(error, AppError::Storage(_)), "{error:?}");
        assert_eq!(
            error.to_string(),
            "File size exceeds supported disk-space accounting"
        );
        assert_eq!(nack_reason(&error), "could not write file");
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn nack_text_is_cut_on_a_character_boundary() {
        use super::truncate_utf8;
        assert_eq!(truncate_utf8("short", 1024), "short");
        assert_eq!(truncate_utf8("abcdef", 3), "abc");
        // "é" is two bytes: a cut inside it backs up to the boundary before it.
        assert_eq!(truncate_utf8("aé", 2), "a");
        assert_eq!(truncate_utf8("aé", 3), "aé");
        assert_eq!(truncate_utf8("🦀", 3), "");
        assert_eq!(truncate_utf8("", 0), "");
    }

    // ── Text size ──

    #[test]
    fn over_long_text_is_refused_before_sending_with_a_clear_error() {
        use super::{ensure_sendable_chat, ensure_sendable_text};
        use crate::lan::protocol::ChatEvent;
        let too_long = |result: Result<(), AppError>| matches!(result, Err(AppError::TextTooLong));
        let plain = super::UnitMeta::default();
        assert!(ensure_sendable_text("hello", &plain).is_ok());
        assert!(ensure_sendable_text(&"a".repeat(900 * 1024), &v2_meta("m-1")).is_ok());

        // Within the receive limit, but the JSON frame around it is not.
        let near_limit = "a".repeat(MAX_TEXT_BYTES - 10);
        assert!(super::encode_frame(&text_frame(&near_limit)).is_err());
        assert!(too_long(ensure_sendable_text(&near_limit, &plain)));
        // Characters that JSON must escape double in size on the wire.
        let quotes = "\"".repeat(600 * 1024);
        assert!(too_long(ensure_sendable_text(&quotes, &plain)));
        // The optional fields count too.
        let with_meta = "a".repeat(MAX_CONTROL_FRAME_BYTES - 40);
        assert!(ensure_sendable_text(&with_meta, &plain).is_ok());
        assert!(too_long(ensure_sendable_text(&with_meta, &v2_meta("m-1"))));
        assert!(too_long(ensure_sendable_text(
            &"a".repeat(MAX_TEXT_BYTES + 1),
            &plain
        )));
        // Whatever is accepted really encodes.
        assert!(super::encode_frame(&text_frame(&with_meta)).is_ok());

        let edit = |text: String| ChatEvent::Edit {
            id: "m-1".into(),
            text,
        };
        assert!(ensure_sendable_chat(&edit("fixed".into())).is_ok());
        assert!(too_long(ensure_sendable_chat(&edit(near_limit))));
    }

    #[test]
    fn rejects_excessive_control_values() {
        assert!(
            validate_message(&Message::Batch {
                count: MAX_BATCH_FILES + 1,
                id: None,
                reply_to: None,
                reply_preview: None,
            })
            .is_err()
        );
        assert!(
            validate_message(&Message::Text {
                text: "x".repeat(MAX_TEXT_BYTES + 1),
                id: None,
                reply_to: None,
                reply_preview: None,
                sent_at: None,
            })
            .is_err()
        );
        assert!(
            validate_message(&Message::Text {
                text: "ok".into(),
                id: Some("x".repeat(129)),
                reply_to: None,
                reply_preview: None,
                sent_at: None,
            })
            .is_err()
        );
        assert!(
            validate_message(&Message::Chat {
                kind: "react".into(),
                id: "m1".into(),
                text: None,
                emoji: Some("x".repeat(65)),
            })
            .is_err()
        );
    }
}
