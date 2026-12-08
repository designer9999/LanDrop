//! Events the backend emits to the webview.
//!
//! Each event has a name constant, a payload struct that is exactly the JSON
//! the frontend receives, and one emit helper. The tests pin every payload's
//! shape: a change here is a change to the contract with `src/lib/platform`.

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::discovery::registry::DiscoveredPeer;
use crate::notifications::NotificationActivation;
use crate::receive::files::ReceivedFiles;
use crate::session::outbound::SendStatus;
use crate::wire::frame::{ChatEvent, VoiceMeta};

pub(crate) const EVENT_LAN_LOG: &str = "lan_log";
pub(crate) const EVENT_PEER_DISCOVERED: &str = "lan_peer_discovered";
pub(crate) const EVENT_PEER_LOST: &str = "lan_peer_lost";
pub(crate) const EVENT_TEXT_RECEIVED: &str = "lan_text_received";
pub(crate) const EVENT_CHAT_EVENT: &str = "lan_chat_event";
pub(crate) const EVENT_FILES_RECEIVED: &str = "lan_files_received";
pub(crate) const EVENT_TRANSFER_PROGRESS: &str = "lan_transfer_progress";
pub(crate) const EVENT_TAILSCALE_STATUS: &str = "tailscale_status";
pub(crate) const EVENT_NOTIFICATION_ACTIVATED: &str = "native-notification-activated";

/// Emit an event nobody waits for. A failure (the webview is gone) is logged.
fn emit_or_log<P: Serialize>(handle: &AppHandle, event: &'static str, payload: &P) {
    if let Err(error) = handle.emit(event, payload) {
        tracing::warn!(event, %error, "event was not delivered to the webview");
    }
}

// ── lan_log ──

/// Severity of a line in the app's log panel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum LogLevel {
    Info,
    Success,
    Warn,
    Error,
}

#[derive(Debug, Serialize)]
pub(crate) struct LanLog<'a> {
    pub(crate) level: LogLevel,
    pub(crate) text: &'a str,
}

/// Show a line in the app's log panel and record it in the diagnostic log.
pub(crate) fn lan_log(handle: &AppHandle, level: LogLevel, text: &str) {
    match level {
        LogLevel::Info | LogLevel::Success => tracing::info!(target: "lan", "{text}"),
        LogLevel::Warn => tracing::warn!(target: "lan", "{text}"),
        LogLevel::Error => tracing::error!(target: "lan", "{text}"),
    }
    if let Err(error) = handle.emit(EVENT_LAN_LOG, &LanLog { level, text }) {
        // The line itself is in the diagnostic log already.
        tracing::debug!(%error, "log line was not delivered to the webview");
    }
}

// ── lan_peer_discovered, lan_peer_lost ──

/// A peer and the route sends to it will try first. `lan_ip` is `null` for a
/// peer known only from an inbound session; `caps` is empty until learned.
#[derive(Debug, Serialize)]
pub(crate) struct PeerDiscovered<'a> {
    id: &'a str,
    alias: &'a str,
    device_type: &'a str,
    ip: &'a str,
    port: u16,
    network: &'a str,
    lan_ip: Option<&'a str>,
    tailscale_ip: Option<&'a str>,
    caps: &'a [String],
}

impl<'a> From<&'a DiscoveredPeer> for PeerDiscovered<'a> {
    fn from(peer: &'a DiscoveredPeer) -> Self {
        Self {
            id: &peer.id,
            alias: &peer.alias,
            device_type: &peer.device_type,
            ip: &peer.ip,
            port: peer.port,
            network: &peer.network,
            lan_ip: peer.lan_ip.as_deref(),
            tailscale_ip: peer.tailscale_ip.as_deref(),
            caps: &peer.caps,
        }
    }
}

/// A peer appeared, or what is known about it changed.
pub(crate) fn peer_discovered(handle: &AppHandle, peer: &DiscoveredPeer) {
    emit_or_log(handle, EVENT_PEER_DISCOVERED, &PeerDiscovered::from(peer));
}

#[derive(Debug, Serialize)]
pub(crate) struct PeerLost<'a> {
    pub(crate) id: &'a str,
}

/// The peer has no route left.
pub(crate) fn peer_lost(handle: &AppHandle, id: &str) {
    emit_or_log(handle, EVENT_PEER_LOST, &PeerLost { id });
}

// ── lan_text_received ──

/// A text message. The optional fields are absent, not `null`, when the
/// sender (1.8.x) did not send them.
#[derive(Debug, Serialize)]
pub(crate) struct TextReceived<'a> {
    pub(crate) peer_id: &'a str,
    pub(crate) text: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) reply_to: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) reply_preview: Option<&'a str>,
    /// Sender clock, unix milliseconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) sent_at: Option<u64>,
}

/// Hand a received text to the app. The sender is acknowledged only when this
/// succeeds, so the result goes back to the caller.
pub(crate) fn text_received(handle: &AppHandle, payload: &TextReceived<'_>) -> tauri::Result<()> {
    handle.emit(EVENT_TEXT_RECEIVED, payload)
}

// ── lan_chat_event ──

/// An edit, deletion or reaction. `text` is present for an edit only; `emoji`
/// for a reaction only, where `null` removes the reaction.
#[derive(Debug, Serialize)]
pub(crate) struct ChatEventReceived<'a> {
    peer_id: &'a str,
    kind: &'static str,
    id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    emoji: Option<Option<&'a str>>,
}

impl<'a> ChatEventReceived<'a> {
    pub(crate) fn new(peer_id: &'a str, event: &'a ChatEvent) -> Self {
        let (kind, text, emoji) = match event {
            ChatEvent::Edit { text, .. } => ("edit", Some(text.as_str()), None),
            ChatEvent::Delete { .. } => ("delete", None, None),
            ChatEvent::React { emoji, .. } => ("react", None, Some(emoji.as_deref())),
        };
        Self {
            peer_id,
            kind,
            id: event.id(),
            text,
            emoji,
        }
    }
}

/// Hand a received chat event to the app; the caller acknowledges on success.
pub(crate) fn chat_event(handle: &AppHandle, payload: &ChatEventReceived<'_>) -> tauri::Result<()> {
    handle.emit(EVENT_CHAT_EVENT, payload)
}

// ── lan_files_received ──

#[derive(Debug, Serialize)]
pub(crate) struct ReceivedFileDetail<'a> {
    name: &'a str,
    path: &'a str,
    size: u64,
}

/// Files written by one receive. `files` and `file_details` list at most
/// `MAX_EVENT_FILES` entries; `file_count` is the number written. The batch
/// fields are absent for a file that arrived outside a batch.
#[derive(Debug, Serialize)]
pub(crate) struct FilesReceived<'a> {
    peer_id: &'a str,
    files: Vec<&'a str>,
    file_details: Vec<ReceivedFileDetail<'a>>,
    file_count: u32,
    /// True when the batch failed after these files were written.
    #[serde(skip_serializing_if = "Option::is_none")]
    partial: Option<bool>,
    /// Number of files the batch announced.
    #[serde(skip_serializing_if = "Option::is_none")]
    expected_files: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reply_to: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reply_preview: Option<&'a str>,
    /// The one file was stored as a voice note: its validated metadata.
    #[serde(skip_serializing_if = "Option::is_none")]
    voice: Option<&'a VoiceMeta>,
}

/// What a batch header announced, and how the batch ended.
#[derive(Debug, Clone, Copy)]
pub(crate) struct BatchOutcome<'a> {
    pub(crate) partial: bool,
    pub(crate) expected_files: u32,
    pub(crate) id: Option<&'a str>,
    pub(crate) reply_to: Option<&'a str>,
    pub(crate) reply_preview: Option<&'a str>,
    /// Reported only when the file was stored as a voice note.
    pub(crate) voice: Option<&'a VoiceMeta>,
}

impl<'a> FilesReceived<'a> {
    /// The files of a receive that was not a batch.
    pub(crate) fn new(peer_id: &'a str, received: &'a ReceivedFiles) -> Self {
        let listed = received.listed();
        Self {
            peer_id,
            files: listed.iter().map(|(name, _, _)| name.as_str()).collect(),
            file_details: listed
                .iter()
                .map(|(name, path, size)| ReceivedFileDetail {
                    name,
                    path,
                    size: *size,
                })
                .collect(),
            file_count: received.total(),
            partial: None,
            expected_files: None,
            id: None,
            reply_to: None,
            reply_preview: None,
            voice: None,
        }
    }

    /// The files a batch wrote, complete or not.
    pub(crate) fn of_batch(
        peer_id: &'a str,
        received: &'a ReceivedFiles,
        batch: BatchOutcome<'a>,
    ) -> Self {
        Self {
            partial: Some(batch.partial),
            expected_files: Some(batch.expected_files),
            id: batch.id,
            reply_to: batch.reply_to,
            reply_preview: batch.reply_preview,
            voice: batch.voice.filter(|_| received.is_voice()),
            ..Self::new(peer_id, received)
        }
    }
}

/// Hand received files to the app; the caller acknowledges on success.
pub(crate) fn files_received(handle: &AppHandle, payload: &FilesReceived<'_>) -> tauri::Result<()> {
    handle.emit(EVENT_FILES_RECEIVED, payload)
}

// ── lan_transfer_progress ──

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TransferDirection {
    Send,
    Receive,
}

/// Every transfer emits `start` first and exactly one of `done` or `error`
/// last; the frontend counts active transfers by them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TransferPhase {
    Start,
    Transferring,
    Done,
    Error,
}

/// How far a send is. Totals are known before the first byte leaves.
#[derive(Debug, Clone, Copy)]
pub(crate) struct SendCounters {
    pub(crate) total_bytes: u64,
    pub(crate) total_files: usize,
    pub(crate) sent_bytes: u64,
    pub(crate) sent_files: usize,
}

/// How far a receive is. `total_bytes` grows as file headers arrive.
#[derive(Debug, Clone, Copy)]
pub(crate) struct ReceiveCounters {
    pub(crate) total_files: u32,
    pub(crate) received_files: u32,
    pub(crate) total_bytes: u64,
    pub(crate) received_bytes: u64,
}

/// Progress of one transfer. A send carries the `sent_*` counters and a
/// receive the `received_*` ones; a failed send carries no counters at all.
/// Fields that do not apply are absent.
#[derive(Debug, Serialize)]
pub(crate) struct TransferProgress<'a> {
    direction: TransferDirection,
    phase: TransferPhase,
    #[serde(skip_serializing_if = "Option::is_none")]
    total_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total_files: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sent_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sent_files: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    received_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    received_files: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    current_file: Option<&'a str>,
    /// Outcome of a finished send.
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<SendStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    peer_id: Option<&'a str>,
}

impl<'a> TransferProgress<'a> {
    fn new(direction: TransferDirection, phase: TransferPhase) -> Self {
        Self {
            direction,
            phase,
            total_bytes: None,
            total_files: None,
            sent_bytes: None,
            sent_files: None,
            received_bytes: None,
            received_files: None,
            current_file: None,
            status: None,
            error: None,
            message_id: None,
            peer_id: None,
        }
    }

    pub(crate) fn send(phase: TransferPhase, counters: SendCounters) -> Self {
        Self {
            total_bytes: Some(counters.total_bytes),
            total_files: Some(counters.total_files as u64),
            sent_bytes: Some(counters.sent_bytes),
            sent_files: Some(counters.sent_files as u64),
            ..Self::new(TransferDirection::Send, phase)
        }
    }

    /// A send that failed or was cancelled, wherever it had got to.
    pub(crate) fn send_failed(error: &'a str) -> Self {
        Self {
            error: Some(error),
            ..Self::new(TransferDirection::Send, TransferPhase::Error)
        }
    }

    pub(crate) fn receive(phase: TransferPhase, counters: ReceiveCounters) -> Self {
        Self {
            total_files: Some(u64::from(counters.total_files)),
            received_files: Some(u64::from(counters.received_files)),
            total_bytes: Some(counters.total_bytes),
            received_bytes: Some(counters.received_bytes),
            ..Self::new(TransferDirection::Receive, phase)
        }
    }

    pub(crate) fn receive_failed(counters: ReceiveCounters, error: &'a str) -> Self {
        Self {
            error: Some(error),
            ..Self::receive(TransferPhase::Error, counters)
        }
    }

    /// The file being transferred right now.
    pub(crate) fn current_file(mut self, name: Option<&'a str>) -> Self {
        self.current_file = name;
        self
    }

    /// How a finished send ended.
    pub(crate) fn status(mut self, status: SendStatus) -> Self {
        self.status = Some(status);
        self
    }

    /// The message and peer this transfer belongs to, so the UI can follow
    /// several transfers at once.
    pub(crate) fn for_unit(
        mut self,
        message_id: Option<&'a str>,
        peer_id: Option<&'a str>,
    ) -> Self {
        self.message_id = message_id;
        self.peer_id = peer_id;
        self
    }
}

pub(crate) fn transfer_progress(handle: &AppHandle, progress: &TransferProgress<'_>) {
    if let Err(error) = handle.emit(EVENT_TRANSFER_PROGRESS, progress) {
        // Up to ten of these a second for each transfer: no warning for each.
        tracing::debug!(%error, "transfer progress was not delivered to the webview");
    }
}

// ── tailscale_status ──

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TailscaleState {
    /// The tailnet inventory is readable; devices are being probed.
    Available,
    /// No usable inventory; `message` says why.
    Unavailable,
    /// Discovery is not running.
    Stopped,
}

#[derive(Debug, Serialize)]
pub(crate) struct TailscaleStatus<'a> {
    pub(crate) state: TailscaleState,
    pub(crate) message: &'a str,
}

pub(crate) fn tailscale_status(handle: &AppHandle, state: TailscaleState, message: &str) {
    emit_or_log(
        handle,
        EVENT_TAILSCALE_STATUS,
        &TailscaleStatus { state, message },
    );
}

// ── native-notification-activated ──

/// The user opened a native notification. The same activation also waits in
/// the queue `take_notification_activations` drains, so a webview that was
/// not listening yet does not lose it.
pub(crate) fn notification_activated(handle: &AppHandle, activation: &NotificationActivation) {
    emit_or_log(handle, EVENT_NOTIFICATION_ACTIVATED, activation);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::receive::files::MAX_EVENT_FILES;
    use serde_json::{Value, json};
    use std::collections::HashMap;

    const PEER: &str = "550e8400-e29b-41d4-a716-446655440000";

    fn shape<P: Serialize>(payload: P) -> Value {
        serde_json::to_value(payload).unwrap()
    }

    #[test]
    fn event_names_are_the_ones_the_frontend_listens_for() {
        assert_eq!(
            [
                EVENT_LAN_LOG,
                EVENT_PEER_DISCOVERED,
                EVENT_PEER_LOST,
                EVENT_TEXT_RECEIVED,
                EVENT_CHAT_EVENT,
                EVENT_FILES_RECEIVED,
                EVENT_TRANSFER_PROGRESS,
                EVENT_TAILSCALE_STATUS,
                EVENT_NOTIFICATION_ACTIVATED,
            ],
            [
                "lan_log",
                "lan_peer_discovered",
                "lan_peer_lost",
                "lan_text_received",
                "lan_chat_event",
                "lan_files_received",
                "lan_transfer_progress",
                "tailscale_status",
                "native-notification-activated",
            ]
        );
    }

    #[test]
    fn lan_log_carries_a_lowercase_level_and_the_text() {
        for (level, name) in [
            (LogLevel::Info, "info"),
            (LogLevel::Success, "success"),
            (LogLevel::Warn, "warn"),
            (LogLevel::Error, "error"),
        ] {
            assert_eq!(
                shape(LanLog {
                    level,
                    text: "TCP listener on port 29171",
                }),
                json!({"level": name, "text": "TCP listener on port 29171"})
            );
        }
    }

    #[test]
    fn peer_discovered_lists_the_peer_and_its_routes() {
        let mut peer = DiscoveredPeer::new(
            PEER.into(),
            "Colleague".into(),
            "desktop".into(),
            "192.168.1.2".into(),
        );
        // Capabilities not learned yet: an empty list, never absent.
        assert_eq!(
            shape(PeerDiscovered::from(&peer)),
            json!({
                "id": PEER,
                "alias": "Colleague",
                "device_type": "desktop",
                "ip": "192.168.1.2",
                "port": 29171,
                "network": "lan",
                "lan_ip": "192.168.1.2",
                "tailscale_ip": null,
                "caps": [],
            })
        );

        peer.set_caps(vec!["ack".into(), "chat2".into()]);
        peer.observe_route("100.100.1.2");
        assert_eq!(
            shape(PeerDiscovered::from(&peer)),
            json!({
                "id": PEER,
                "alias": "Colleague",
                "device_type": "desktop",
                "ip": "192.168.1.2",
                "port": 29171,
                "network": "lan",
                "lan_ip": "192.168.1.2",
                "tailscale_ip": "100.100.1.2",
                "caps": ["ack", "chat2"],
            })
        );
    }

    #[test]
    fn a_peer_known_only_from_an_inbound_session_has_a_null_lan_ip() {
        let mut peers = HashMap::new();
        let (stranger, _) =
            crate::discovery::registry::register_inbound_peer(&mut peers, PEER, "192.168.1.66");
        assert_eq!(
            shape(PeerDiscovered::from(&stranger)),
            json!({
                "id": PEER,
                "alias": "Device-550e8400",
                "device_type": "desktop",
                "ip": "192.168.1.66",
                "port": 29171,
                "network": "lan",
                "lan_ip": null,
                "tailscale_ip": null,
                "caps": [],
            })
        );
    }

    #[test]
    fn peer_lost_carries_only_the_id() {
        assert_eq!(shape(PeerLost { id: PEER }), json!({"id": PEER}));
    }

    #[test]
    fn text_received_omits_what_a_legacy_sender_did_not_send() {
        assert_eq!(
            shape(TextReceived {
                peer_id: PEER,
                text: "hi",
                id: None,
                reply_to: None,
                reply_preview: None,
                sent_at: None,
            }),
            json!({"peer_id": PEER, "text": "hi"})
        );
        assert_eq!(
            shape(TextReceived {
                peer_id: PEER,
                text: "hi",
                id: Some("m1"),
                reply_to: Some("m0"),
                reply_preview: Some("earlier text"),
                sent_at: Some(1_700_000_000_000),
            }),
            json!({
                "peer_id": PEER,
                "text": "hi",
                "id": "m1",
                "reply_to": "m0",
                "reply_preview": "earlier text",
                "sent_at": 1_700_000_000_000_u64,
            })
        );
    }

    #[test]
    fn chat_event_carries_text_for_an_edit_and_emoji_for_a_reaction_only() {
        let edit = ChatEvent::Edit {
            id: "m1".into(),
            text: "fixed".into(),
        };
        assert_eq!(
            shape(ChatEventReceived::new(PEER, &edit)),
            json!({"peer_id": PEER, "kind": "edit", "id": "m1", "text": "fixed"})
        );
        let delete = ChatEvent::Delete { id: "m1".into() };
        assert_eq!(
            shape(ChatEventReceived::new(PEER, &delete)),
            json!({"peer_id": PEER, "kind": "delete", "id": "m1"})
        );
        let react = ChatEvent::React {
            id: "m1".into(),
            emoji: Some("👍".into()),
        };
        assert_eq!(
            shape(ChatEventReceived::new(PEER, &react)),
            json!({"peer_id": PEER, "kind": "react", "id": "m1", "emoji": "👍"})
        );
        // Removing a reaction is an explicit null, not a missing field.
        let unreact = ChatEvent::React {
            id: "m1".into(),
            emoji: None,
        };
        assert_eq!(
            shape(ChatEventReceived::new(PEER, &unreact)),
            json!({"peer_id": PEER, "kind": "react", "id": "m1", "emoji": null})
        );
        // The event's kind is the kind the wire frame and the frontend use.
        for event in [edit, delete, react] {
            let payload = shape(ChatEventReceived::new(PEER, &event));
            assert_eq!(payload["kind"], shape(&event)["kind"]);
        }
    }

    #[test]
    fn files_received_event_lists_at_most_the_cap_and_reports_the_true_count() {
        let mut one = ReceivedFiles::default();
        one.push("a.txt".into(), "C:/in/a.txt".into(), 3);
        assert_eq!(
            shape(FilesReceived::new("peer-1", &one)),
            json!({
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
        let payload = shape(FilesReceived::new("peer-1", &many));
        assert_eq!(payload["files"].as_array().unwrap().len(), MAX_EVENT_FILES);
        assert_eq!(
            payload["file_details"].as_array().unwrap().len(),
            MAX_EVENT_FILES
        );
        assert_eq!(payload["file_count"], MAX_EVENT_FILES + 300);
    }

    #[test]
    fn files_received_from_a_batch_adds_the_batch_fields() {
        let mut received = ReceivedFiles::default();
        received.push("a.txt".into(), "C:/in/a.txt".into(), 3);
        let base = json!({
            "peer_id": PEER,
            "files": ["a.txt"],
            "file_details": [{"name": "a.txt", "path": "C:/in/a.txt", "size": 3}],
            "file_count": 1,
        });

        // A 1.8.x batch: no id, no reply. `partial` and `expected_files` are
        // always present for a batch.
        let mut legacy = base.clone();
        legacy["partial"] = json!(false);
        legacy["expected_files"] = json!(1);
        assert_eq!(
            shape(FilesReceived::of_batch(
                PEER,
                &received,
                BatchOutcome {
                    partial: false,
                    expected_files: 1,
                    id: None,
                    reply_to: None,
                    reply_preview: None,
                    voice: None,
                },
            )),
            legacy
        );

        // A v2 batch that failed after its first file.
        let mut failed = base;
        failed["partial"] = json!(true);
        failed["expected_files"] = json!(4);
        failed["id"] = json!("m1");
        failed["reply_to"] = json!("m0");
        failed["reply_preview"] = json!("earlier text");
        assert_eq!(
            shape(FilesReceived::of_batch(
                PEER,
                &received,
                BatchOutcome {
                    partial: true,
                    expected_files: 4,
                    id: Some("m1"),
                    reply_to: Some("m0"),
                    reply_preview: Some("earlier text"),
                    voice: None,
                },
            )),
            failed
        );
    }

    #[test]
    fn files_received_carries_voice_metadata_only_for_a_stored_voice_note() {
        let voice = VoiceMeta {
            duration_ms: 4200,
            waveform: "AAEC".into(),
        };
        let outcome = BatchOutcome {
            partial: false,
            expected_files: 1,
            id: Some("m1"),
            reply_to: None,
            reply_preview: None,
            voice: Some(&voice),
        };
        let mut ordinary = ReceivedFiles::default();
        ordinary.push("a.m4a".into(), "C:/in/a.m4a".into(), 3);
        let payload = shape(FilesReceived::of_batch(PEER, &ordinary, outcome));
        assert!(payload.get("voice").is_none(), "{payload}");

        let mut stored = ReceivedFiles::default();
        stored.push("a.m4a".into(), "C:/data/voice/voice-note-1.m4a".into(), 3);
        stored.mark_voice();
        assert_eq!(
            shape(FilesReceived::of_batch(PEER, &stored, outcome)),
            json!({
                "peer_id": PEER,
                "files": ["a.m4a"],
                "file_details": [
                    {"name": "a.m4a", "path": "C:/data/voice/voice-note-1.m4a", "size": 3}
                ],
                "file_count": 1,
                "partial": false,
                "expected_files": 1,
                "id": "m1",
                "voice": {"duration_ms": 4200, "waveform": "AAEC"},
            })
        );
    }

    #[test]
    fn send_progress_has_the_sent_counters_and_a_status_when_done() {
        let counters = |sent_bytes, sent_files| SendCounters {
            total_bytes: 2048,
            total_files: 2,
            sent_bytes,
            sent_files,
        };
        assert_eq!(
            shape(TransferProgress::send(TransferPhase::Start, counters(0, 0))),
            json!({
                "direction": "send",
                "phase": "start",
                "total_bytes": 2048,
                "total_files": 2,
                "sent_bytes": 0,
                "sent_files": 0,
            })
        );
        assert_eq!(
            shape(
                TransferProgress::send(TransferPhase::Transferring, counters(1024, 1))
                    .current_file(Some("docs/a.txt"))
                    .for_unit(Some("m1"), Some(PEER))
            ),
            json!({
                "direction": "send",
                "phase": "transferring",
                "total_bytes": 2048,
                "total_files": 2,
                "sent_bytes": 1024,
                "sent_files": 1,
                "current_file": "docs/a.txt",
                "message_id": "m1",
                "peer_id": PEER,
            })
        );
        for (status, name) in [
            (SendStatus::Delivered, "delivered"),
            (SendStatus::Sent, "sent"),
        ] {
            assert_eq!(
                shape(
                    TransferProgress::send(TransferPhase::Done, counters(2048, 2))
                        .status(status)
                        .for_unit(None, Some(PEER))
                ),
                json!({
                    "direction": "send",
                    "phase": "done",
                    "total_bytes": 2048,
                    "total_files": 2,
                    "sent_bytes": 2048,
                    "sent_files": 2,
                    "status": name,
                    "peer_id": PEER,
                })
            );
        }
    }

    #[test]
    fn a_failed_send_reports_the_error_without_counters() {
        assert_eq!(
            shape(TransferProgress::send_failed("cancelled").for_unit(Some("m1"), Some(PEER))),
            json!({
                "direction": "send",
                "phase": "error",
                "error": "cancelled",
                "message_id": "m1",
                "peer_id": PEER,
            })
        );
    }

    #[test]
    fn receive_progress_has_the_received_counters_in_every_phase() {
        let counters = ReceiveCounters {
            total_files: 3,
            received_files: 1,
            total_bytes: 4096,
            received_bytes: 1024,
        };
        for (phase, name) in [
            (TransferPhase::Start, "start"),
            (TransferPhase::Transferring, "transferring"),
            (TransferPhase::Done, "done"),
        ] {
            assert_eq!(
                shape(TransferProgress::receive(phase, counters).for_unit(None, Some(PEER))),
                json!({
                    "direction": "receive",
                    "phase": name,
                    "total_files": 3,
                    "received_files": 1,
                    "total_bytes": 4096,
                    "received_bytes": 1024,
                    "peer_id": PEER,
                })
            );
        }
        assert_eq!(
            shape(
                TransferProgress::receive(TransferPhase::Transferring, counters)
                    .current_file(Some("b.txt"))
                    .for_unit(Some("m1"), Some(PEER))
            ),
            json!({
                "direction": "receive",
                "phase": "transferring",
                "total_files": 3,
                "received_files": 1,
                "total_bytes": 4096,
                "received_bytes": 1024,
                "current_file": "b.txt",
                "message_id": "m1",
                "peer_id": PEER,
            })
        );
        assert_eq!(
            shape(
                TransferProgress::receive_failed(counters, "File transfer stalled")
                    .for_unit(Some("m1"), Some(PEER))
            ),
            json!({
                "direction": "receive",
                "phase": "error",
                "error": "File transfer stalled",
                "total_files": 3,
                "received_files": 1,
                "total_bytes": 4096,
                "received_bytes": 1024,
                "message_id": "m1",
                "peer_id": PEER,
            })
        );
    }

    #[test]
    fn tailscale_status_carries_a_lowercase_state_and_a_message() {
        for (state, name) in [
            (TailscaleState::Available, "available"),
            (TailscaleState::Unavailable, "unavailable"),
            (TailscaleState::Stopped, "stopped"),
        ] {
            assert_eq!(
                shape(TailscaleStatus {
                    state,
                    message: "Discovery stopped",
                }),
                json!({"state": name, "message": "Discovery stopped"})
            );
        }
    }
}
