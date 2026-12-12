//! Frames: the messages of the wire protocol, their limits, validation and
//! encoding. Pure: no I/O.

use serde::{Deserialize, Serialize};

use crate::error::AppError;

pub(crate) const TCP_PORT: u16 = 29171;
pub(crate) const CHUNK_SIZE: usize = 262144; // 256KB
pub(crate) const MDNS_SERVICE_TYPE: &str = "_landrop._tcp.local.";

/// Peer sends `ack` frames after committing a unit that carried an `id`.
pub(crate) const CAP_ACK: &str = "ack";
/// Peer understands `chat` frames (edit/delete/react).
pub(crate) const CAP_CHAT: &str = "chat2";
/// Peer stores a `batch` with `voice` metadata as a voice note. Informational:
/// a sender attaches the metadata whatever the peer advertises, and a peer
/// without it receives an ordinary audio file.
pub(crate) const CAP_VOICE: &str = "voice1";
/// Discovery hint only. No capability can disable authenticated transport.
pub(crate) const LOCAL_CAPS: &[&str] = &[CAP_ACK, CAP_CHAT, CAP_VOICE, "tls13"];
/// Bounds applied to capability lists received from the network.
pub(crate) const MAX_CAPS: usize = 16;
pub(crate) const MAX_CAP_BYTES: usize = 32;

pub(crate) fn local_caps() -> Vec<String> {
    LOCAL_CAPS.iter().map(|cap| (*cap).to_string()).collect()
}

/// Parse a comma-separated TXT `caps` value, dropping empty and oversized
/// entries. A missing value (LanDrop 1.8.x) parses to an empty list.
pub(crate) fn parse_caps(raw: &str) -> Vec<String> {
    let mut caps: Vec<String> = Vec::new();
    for cap in raw.split(',').map(str::trim) {
        if cap.is_empty() || cap.len() > MAX_CAP_BYTES || caps.iter().any(|c| c == cap) {
            continue;
        }
        caps.push(cap.to_string());
        if caps.len() == MAX_CAPS {
            break;
        }
    }
    caps
}

/// Wire protocol v2. Every field added after 1.8.x is optional (or defaults)
/// and omitted when unset, so 1.8.x peers parse v2 frames and a v2 frame
/// without the new fields is byte-identical to its 1.8.x encoding.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type")]
pub(crate) enum Message {
    #[serde(rename = "discover")]
    Discover,
    #[serde(rename = "identity")]
    Identity {
        app: String,
        alias: String,
        device_type: String,
        #[serde(default)]
        caps: Vec<String>,
    },
    #[serde(rename = "text")]
    Text {
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reply_to: Option<String>,
        /// Short text of the quoted message, so the quote still renders when
        /// the receiver lacks the original (pre-2.0 history, deleted locally).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reply_preview: Option<String>,
        /// Sender clock, unix milliseconds.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sent_at: Option<u64>,
    },
    #[serde(rename = "file")]
    File { name: String, size: u64 },
    #[serde(rename = "dir")]
    Dir { name: String },
    #[serde(rename = "batch")]
    Batch {
        count: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reply_to: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reply_preview: Option<String>,
        /// The batch is a voice note. Read leniently: a value a peer got wrong
        /// is clamped or dropped, it never fails the batch.
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "untrusted_voice"
        )]
        voice: Option<VoiceMeta>,
    },
    #[serde(rename = "done")]
    Done,
    /// Receiver → sender after committing a unit that carried an `id`.
    #[serde(rename = "ack")]
    Ack {
        id: String,
        ok: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Edit, delete or react to an earlier message. Only sent to `chat2` peers.
    /// `kind` stays a string on the wire so an unknown future kind is refused
    /// with an `ack{ok:false}` instead of failing to parse the frame.
    #[serde(rename = "chat")]
    Chat {
        kind: String,
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        emoji: Option<String>,
    },
}

/// Longest voice note the metadata may describe: one hour.
pub(crate) const MAX_VOICE_DURATION_MS: u32 = 60 * 60 * 1000;
/// Longest waveform, in base64 characters (96 one-byte bars; LanDrop sends 48).
pub(crate) const MAX_VOICE_WAVEFORM_CHARS: usize = 128;

/// What makes a one-file audio batch a voice note: how long it plays and a
/// coarse waveform, one byte per bar, in standard base64. The same shape is
/// accepted from the frontend (`lan_send_files`) and reported to it
/// (`lan_files_received`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct VoiceMeta {
    pub(crate) duration_ms: u32,
    pub(crate) waveform: String,
}

impl VoiceMeta {
    /// Within the bounds a sender may put on the wire.
    pub(crate) fn is_within_bounds(&self) -> bool {
        self.duration_ms <= MAX_VOICE_DURATION_MS && is_waveform(&self.waveform)
    }

    /// Metadata a peer sent, made safe: a duration that is not a non-negative
    /// number means there is no usable metadata; one beyond the limit is
    /// clamped to it; a waveform that is too long or not base64 is dropped
    /// (the player then draws a plain track).
    fn from_untrusted(value: &serde_json::Value) -> Option<Self> {
        let duration = value.get("duration_ms")?;
        let duration_ms = match duration.as_u64() {
            Some(ms) => ms,
            None => {
                let ms = duration
                    .as_f64()
                    .filter(|ms| ms.is_finite() && *ms >= 0.0)?;
                // Saturating float-to-int conversion; the value is non-negative.
                ms.round() as u64
            }
        };
        let duration_ms = u32::try_from(duration_ms.min(u64::from(MAX_VOICE_DURATION_MS))).ok()?;
        let waveform = value
            .get("waveform")
            .and_then(serde_json::Value::as_str)
            .filter(|waveform| is_waveform(waveform))
            .unwrap_or_default()
            .to_string();
        Some(Self {
            duration_ms,
            waveform,
        })
    }
}

/// Standard base64 alphabet and padding, within the length bound.
fn is_waveform(waveform: &str) -> bool {
    waveform.len() <= MAX_VOICE_WAVEFORM_CHARS
        && waveform
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='))
}

/// `batch.voice` as a peer sent it: any JSON value is accepted here and
/// becomes either usable metadata or none.
fn untrusted_voice<'de, D>(deserializer: D) -> Result<Option<VoiceMeta>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(value.as_ref().and_then(VoiceMeta::from_untrusted))
}

/// Chat event as accepted from the frontend (`lan_send_chat_event`) and as
/// interpreted from a received `chat` frame.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum ChatEvent {
    Edit { id: String, text: String },
    Delete { id: String },
    React { id: String, emoji: Option<String> },
}

impl ChatEvent {
    pub(crate) fn id(&self) -> &str {
        match self {
            Self::Edit { id, .. } | Self::Delete { id } | Self::React { id, .. } => id,
        }
    }

    pub(crate) fn into_message(self) -> Message {
        match self {
            Self::Edit { id, text } => Message::Chat {
                kind: "edit".into(),
                id,
                text: Some(text),
                emoji: None,
            },
            Self::Delete { id } => Message::Chat {
                kind: "delete".into(),
                id,
                text: None,
                emoji: None,
            },
            Self::React { id, emoji } => Message::Chat {
                kind: "react".into(),
                id,
                text: None,
                emoji,
            },
        }
    }

    /// Interpret a received `chat` frame; `None` for an unknown or malformed kind.
    pub(crate) fn from_frame(
        kind: &str,
        id: String,
        text: Option<String>,
        emoji: Option<String>,
    ) -> Option<Self> {
        match kind {
            "edit" => Some(Self::Edit { id, text: text? }),
            "delete" => Some(Self::Delete { id }),
            "react" => Some(Self::React { id, emoji }),
            _ => None,
        }
    }
}

pub(crate) const MAX_CONTROL_FRAME_BYTES: usize = 1024 * 1024;
pub(crate) const MAX_TEXT_BYTES: usize = 1024 * 1024;
const MAX_TRANSFER_PATH_BYTES: usize = 4096;
pub(crate) const MAX_BATCH_FILES: u32 = 100_000;
const MAX_MESSAGE_ID_BYTES: usize = 128;
const MAX_CHAT_KIND_BYTES: usize = 32;
const MAX_EMOJI_BYTES: usize = 64;
pub(crate) const MAX_ACK_ERROR_BYTES: usize = 1024;
/// Wire bounds for identity capabilities; stored lists are further trimmed
/// by `parse_caps`.
const MAX_WIRE_CAPS: usize = 64;
const MAX_WIRE_CAP_BYTES: usize = 64;

/// Upper bound for a quoted-message preview on the wire (200 chars of UTF-8).
const MAX_REPLY_PREVIEW_BYTES: usize = 800;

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

pub(crate) fn ensure_frame_fits(msg: &Message) -> Result<(), AppError> {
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

fn id_too_long(id: Option<&String>) -> bool {
    id.is_some_and(|id| id.is_empty() || id.len() > MAX_MESSAGE_ID_BYTES)
}

pub(crate) fn validate_message(msg: &Message) -> Result<(), AppError> {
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
        Message::Batch {
            voice: Some(voice), ..
        } if !voice.is_within_bounds() => "Voice note metadata exceeds its limits".to_string(),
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
pub(crate) fn encode_frame(msg: &Message) -> Result<Vec<u8>, AppError> {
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

pub(crate) fn message_kind(message: &Message) -> &'static str {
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

#[cfg(test)]
mod tests {
    use super::{ChatEvent, Message, VoiceMeta, parse_caps};

    #[test]
    fn legacy_1_8_frames_still_parse() {
        let frames = [
            r#"{"type":"discover"}"#,
            r#"{"type":"identity","app":"LanDrop","alias":"Old","device_type":"desktop"}"#,
            r#"{"type":"text","text":"hi"}"#,
            r#"{"type":"file","name":"a.txt","size":3}"#,
            r#"{"type":"dir","name":"docs"}"#,
            r#"{"type":"batch","count":2}"#,
            r#"{"type":"done"}"#,
        ];
        for frame in frames {
            serde_json::from_str::<Message>(frame).unwrap_or_else(|e| panic!("{frame}: {e}"));
        }
        let Message::Identity { caps, .. } = serde_json::from_str(frames[1]).unwrap() else {
            panic!("expected identity");
        };
        assert!(caps.is_empty(), "1.8.x identity has no capabilities");
        let Message::Text {
            id,
            reply_to,
            sent_at,
            ..
        } = serde_json::from_str(frames[2]).unwrap()
        else {
            panic!("expected text");
        };
        assert_eq!((id, reply_to, sent_at), (None, None, None));
        let Message::Batch {
            count,
            id,
            reply_to,
            reply_preview,
            voice,
        } = serde_json::from_str(frames[5]).unwrap()
        else {
            panic!("expected batch");
        };
        assert_eq!((count, id, reply_to, reply_preview), (2, None, None, None));
        assert_eq!(voice, None);
    }

    #[test]
    fn v2_frames_without_new_fields_are_byte_identical_to_1_8() {
        let text = Message::Text {
            text: "hi".into(),
            id: None,
            reply_to: None,
            reply_preview: None,
            sent_at: None,
        };
        assert_eq!(
            serde_json::to_string(&text).unwrap(),
            r#"{"type":"text","text":"hi"}"#
        );
        let batch = Message::Batch {
            count: 2,
            id: None,
            reply_to: None,
            reply_preview: None,
            voice: None,
        };
        assert_eq!(
            serde_json::to_string(&batch).unwrap(),
            r#"{"type":"batch","count":2}"#
        );
        // A v2 batch without voice metadata is the 2.0.x frame, byte for byte.
        let v2 = Message::Batch {
            count: 1,
            id: Some("m1".into()),
            reply_to: Some("m0".into()),
            reply_preview: Some("earlier text".into()),
            voice: None,
        };
        assert_eq!(
            serde_json::to_string(&v2).unwrap(),
            r#"{"type":"batch","count":1,"id":"m1","reply_to":"m0","reply_preview":"earlier text"}"#
        );
    }

    #[test]
    fn a_voice_batch_adds_one_field_after_the_v2_fields() {
        let voice = VoiceMeta {
            duration_ms: 4200,
            waveform: "AAEC/w==".into(),
        };
        let batch = Message::Batch {
            count: 1,
            id: Some("m1".into()),
            reply_to: None,
            reply_preview: None,
            voice: Some(voice.clone()),
        };
        let json = serde_json::to_string(&batch).unwrap();
        assert_eq!(
            json,
            r#"{"type":"batch","count":1,"id":"m1","voice":{"duration_ms":4200,"waveform":"AAEC/w=="}}"#
        );
        let Message::Batch {
            count,
            id,
            voice: parsed,
            ..
        } = serde_json::from_str(&json).unwrap()
        else {
            panic!("expected batch");
        };
        assert_eq!((count, id.as_deref(), parsed), (1, Some("m1"), Some(voice)));
        assert!(super::validate_message(&batch).is_ok());
    }

    #[test]
    fn voice_metadata_from_a_peer_is_clamped_and_never_fails_the_batch() {
        let voice_of = |voice: &str| {
            let frame = format!(r#"{{"type":"batch","count":1,"id":"m1","voice":{voice}}}"#);
            let message: Message =
                serde_json::from_str(&frame).unwrap_or_else(|e| panic!("{frame}: {e}"));
            assert!(super::validate_message(&message).is_ok(), "{frame}");
            let Message::Batch { count, voice, .. } = message else {
                panic!("expected batch");
            };
            assert_eq!(count, 1);
            voice
        };
        let meta = |duration_ms: u32, waveform: &str| {
            Some(VoiceMeta {
                duration_ms,
                waveform: waveform.into(),
            })
        };
        assert_eq!(
            voice_of(r#"{"duration_ms":1500,"waveform":"gIA="}"#),
            meta(1500, "gIA=")
        );
        // Longer than an hour: clamped to the hour.
        assert_eq!(
            voice_of(r#"{"duration_ms":99999999999,"waveform":""}"#),
            meta(super::MAX_VOICE_DURATION_MS, "")
        );
        assert_eq!(
            voice_of(r#"{"duration_ms":1e300,"waveform":""}"#),
            meta(super::MAX_VOICE_DURATION_MS, "")
        );
        // A fractional duration is rounded; extra fields are ignored.
        assert_eq!(
            voice_of(r#"{"duration_ms":2500.6,"waveform":"AA==","peaks":[1,2]}"#),
            meta(2501, "AA==")
        );
        // A waveform that is too long, not base64 or not a string is dropped.
        let long = "A".repeat(super::MAX_VOICE_WAVEFORM_CHARS + 1);
        assert_eq!(
            voice_of(&format!(r#"{{"duration_ms":10,"waveform":"{long}"}}"#)),
            meta(10, "")
        );
        assert_eq!(
            voice_of(r#"{"duration_ms":10,"waveform":"<svg onload=x>"}"#),
            meta(10, "")
        );
        assert_eq!(
            voice_of(r#"{"duration_ms":10,"waveform":[1,2]}"#),
            meta(10, "")
        );
        assert_eq!(voice_of(r#"{"duration_ms":10}"#), meta(10, ""));
        // Without a usable duration there is no voice note, only the file.
        for voice in [
            r#"{"duration_ms":-5,"waveform":"AA=="}"#,
            r#"{"duration_ms":"long","waveform":"AA=="}"#,
            r#"{"waveform":"AA=="}"#,
            r#""voice""#,
            "[1,2,3]",
            "null",
            "true",
        ] {
            assert_eq!(voice_of(voice), None, "{voice}");
        }
    }

    #[test]
    fn advertises_the_voice_capability() {
        assert_eq!(super::local_caps(), vec!["ack", "chat2", "voice1", "tls13"]);
    }

    #[test]
    fn v2_fields_round_trip_and_unknown_fields_are_ignored() {
        let text = Message::Text {
            text: "hi".into(),
            id: Some("m1".into()),
            reply_to: Some("m0".into()),
            reply_preview: Some("earlier text".into()),
            sent_at: Some(1_700_000_000_000),
        };
        let json = serde_json::to_string(&text).unwrap();
        assert_eq!(
            json,
            r#"{"type":"text","text":"hi","id":"m1","reply_to":"m0","reply_preview":"earlier text","sent_at":1700000000000}"#
        );
        // A future peer may add more fields; they must not break parsing.
        let future = r#"{"type":"ack","id":"m1","ok":false,"error":"disk full","extra":1}"#;
        let Message::Ack { id, ok, error } = serde_json::from_str(future).unwrap() else {
            panic!("expected ack");
        };
        assert_eq!(
            (id.as_str(), ok, error.as_deref()),
            ("m1", false, Some("disk full"))
        );
        let chat = r#"{"type":"chat","kind":"react","id":"m1","emoji":"👍"}"#;
        let Message::Chat {
            kind,
            id,
            text,
            emoji,
        } = serde_json::from_str(chat).unwrap()
        else {
            panic!("expected chat");
        };
        assert_eq!(
            ChatEvent::from_frame(&kind, id, text, emoji),
            Some(ChatEvent::React {
                id: "m1".into(),
                emoji: Some("👍".into())
            })
        );
    }

    #[test]
    fn chat_events_deserialize_from_the_frontend_shape() {
        let edit: ChatEvent =
            serde_json::from_str(r#"{"kind":"edit","id":"m1","text":"fixed"}"#).unwrap();
        assert_eq!(
            edit,
            ChatEvent::Edit {
                id: "m1".into(),
                text: "fixed".into()
            }
        );
        let unreact: ChatEvent =
            serde_json::from_str(r#"{"kind":"react","id":"m1","emoji":null}"#).unwrap();
        assert_eq!(
            unreact,
            ChatEvent::React {
                id: "m1".into(),
                emoji: None
            }
        );
        assert!(ChatEvent::from_frame("pin", "m1".into(), None, None).is_none());
        assert!(ChatEvent::from_frame("edit", "m1".into(), None, None).is_none());
    }

    #[test]
    fn parses_bounded_capability_lists() {
        assert_eq!(parse_caps("ack,chat2"), vec!["ack", "chat2"]);
        assert_eq!(parse_caps(" ack , ,ack,chat2 "), vec!["ack", "chat2"]);
        assert!(parse_caps("").is_empty());
        assert!(parse_caps(&"x".repeat(64)).is_empty());
        assert_eq!(parse_caps(&vec!["a"; 40].join(",")).len(), 1);
        let many: Vec<String> = (0..40).map(|i| format!("c{i}")).collect();
        assert_eq!(parse_caps(&many.join(",")).len(), super::MAX_CAPS);
    }
}

#[cfg(test)]
mod validation_tests {
    use super::{
        MAX_BATCH_FILES, MAX_TEXT_BYTES, MAX_VOICE_DURATION_MS, Message, VoiceMeta,
        validate_message,
    };

    #[test]
    fn control_frames_are_encoded_as_one_length_prefixed_buffer() {
        let frame = super::encode_frame(&Message::Done).unwrap();
        let json = br#"{"type":"done"}"#;
        assert_eq!(&frame[..4], &(json.len() as u32).to_be_bytes());
        assert_eq!(&frame[4..], json);
    }

    #[test]
    fn rejects_excessive_control_values() {
        assert!(
            validate_message(&Message::Batch {
                count: MAX_BATCH_FILES + 1,
                id: None,
                reply_to: None,
                reply_preview: None,
                voice: None,
            })
            .is_err()
        );
        // Voice metadata beyond its bounds is never sent.
        let voice_batch = |duration_ms: u32, waveform: &str| Message::Batch {
            count: 1,
            id: Some("m1".into()),
            reply_to: None,
            reply_preview: None,
            voice: Some(VoiceMeta {
                duration_ms,
                waveform: waveform.into(),
            }),
        };
        assert!(validate_message(&voice_batch(MAX_VOICE_DURATION_MS, &"A".repeat(128))).is_ok());
        assert!(validate_message(&voice_batch(MAX_VOICE_DURATION_MS + 1, "")).is_err());
        assert!(validate_message(&voice_batch(1000, &"A".repeat(129))).is_err());
        assert!(validate_message(&voice_batch(1000, "not base64!")).is_err());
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
