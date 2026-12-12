//! LAN commands: the service, sending, receive folders, this device.

use serde::Serialize;
use std::collections::HashMap;
use tauri::State;

use crate::error::AppError;
use crate::media::scope::is_audio_name;
use crate::service::LanService;
use crate::session::outbound::{SendStatus, UnitMeta};
use crate::wire::frame::{ChatEvent, VoiceMeta};

#[derive(Serialize)]
pub(crate) struct ReceiveFolderSettingsResponse {
    pub(crate) default_out_folder: String,
    pub(crate) peer_folders: HashMap<String, String>,
    pub(crate) sort_by_date: bool,
}

/// Resolves once the transfer listener is bound and discovery is running;
/// rejects with the bind error when TCP 29171 cannot be opened.
#[tauri::command]
pub(crate) async fn start_lan_service(state: State<'_, LanService>) -> Result<(), AppError> {
    state.start().await
}

/// Part of the existing, user-initiated "Forget this device" action.
/// Clearing history alone must never reset the saved encryption identity.
#[tauri::command]
pub(crate) async fn forget_peer_key(
    peer_id: uuid::Uuid,
    state: State<'_, LanService>,
) -> Result<(), AppError> {
    state.forget_peer_key(peer_id).await
}

/// Force a fresh mDNS scan by restarting the discovery service.
/// Useful when peers can't find each other due to lost multicast packets.
#[tauri::command]
pub(crate) async fn refresh_lan_discovery(state: State<'_, LanService>) -> Result<(), AppError> {
    state.stop().await;
    // start() awaits the previous run's JoinHandle, so the old daemon has sent
    // its mDNS goodbye and released the TCP port before the new one spawns.
    state.start().await
}

/// `{ status: "delivered" | "sent" | "unsupported" }`
#[derive(Serialize)]
pub(crate) struct SendOutcome {
    pub(crate) status: SendStatus,
}

/// Longest quoted-message preview carried with a reply, in characters.
const MAX_REPLY_PREVIEW_CHARS: usize = 200;

fn unit_meta(
    message_id: Option<String>,
    reply_to: Option<String>,
    reply_preview: Option<String>,
) -> UnitMeta {
    let non_empty = |value: Option<String>| value.filter(|v| !v.trim().is_empty());
    let reply_to = non_empty(reply_to);
    UnitMeta {
        id: non_empty(message_id),
        // A preview without the message it quotes means nothing.
        reply_preview: reply_to
            .as_ref()
            .and(non_empty(reply_preview))
            .map(|text| text.chars().take(MAX_REPLY_PREVIEW_CHARS).collect()),
        reply_to,
        voice: None,
    }
}

/// Voice metadata for a send of `paths`: only one audio file can be a voice
/// note, and the metadata must be within its wire bounds.
fn voice_for_send(
    paths: &[String],
    voice: Option<VoiceMeta>,
) -> Result<Option<VoiceMeta>, AppError> {
    let Some(voice) = voice else {
        return Ok(None);
    };
    match paths {
        [path] if is_audio_name(path) && voice.is_within_bounds() => Ok(Some(voice)),
        [path] if is_audio_name(path) => Err(AppError::invalid_input(
            "Voice note metadata exceeds its limits",
        )),
        _ => Err(AppError::invalid_input(
            "A voice note is exactly one audio file",
        )),
    }
}

#[tauri::command]
pub(crate) async fn lan_send_text(
    peer_id: String,
    text: String,
    peer_ip: Option<String>,
    message_id: Option<String>,
    reply_to: Option<String>,
    reply_preview: Option<String>,
    state: State<'_, LanService>,
) -> Result<SendOutcome, AppError> {
    let status = state
        .send_text(
            &peer_id,
            peer_ip.as_deref(),
            &text,
            unit_meta(message_id, reply_to, reply_preview),
        )
        .await?;
    Ok(SendOutcome { status })
}

/// `voice` (`{ duration_ms, waveform }`) marks the one audio file in `paths`
/// as a voice note.
#[tauri::command]
#[expect(
    clippy::too_many_arguments,
    reason = "a command's arguments are the frontend's contract"
)]
pub(crate) async fn lan_send_files(
    peer_id: String,
    paths: Vec<String>,
    peer_ip: Option<String>,
    message_id: Option<String>,
    reply_to: Option<String>,
    reply_preview: Option<String>,
    voice: Option<VoiceMeta>,
    state: State<'_, LanService>,
) -> Result<SendOutcome, AppError> {
    let meta = UnitMeta {
        voice: voice_for_send(&paths, voice)?,
        ..unit_meta(message_id, reply_to, reply_preview)
    };
    let status = state
        .send_files(&peer_id, peer_ip.as_deref(), &paths, meta)
        .await?;
    Ok(SendOutcome { status })
}

#[tauri::command]
pub(crate) async fn lan_send_chat_event(
    peer_id: String,
    event: ChatEvent,
    peer_ip: Option<String>,
    state: State<'_, LanService>,
) -> Result<SendOutcome, AppError> {
    let status = state
        .send_chat_event(&peer_id, peer_ip.as_deref(), event)
        .await?;
    Ok(SendOutcome { status })
}

/// Cancel an in-flight `lan_send_text`/`lan_send_files` started with this id.
/// The cancelled send rejects with `"cancelled"`.
#[tauri::command]
pub(crate) fn lan_cancel_transfer(message_id: String, state: State<'_, LanService>) -> bool {
    state.cancel_transfer(&message_id)
}

#[tauri::command]
pub(crate) async fn set_default_out_folder(
    folder: String,
    state: State<'_, LanService>,
) -> Result<(), AppError> {
    state.set_default_folder(&folder).await
}

#[tauri::command]
pub(crate) async fn set_peer_out_folder(
    peer_id: String,
    folder: String,
    state: State<'_, LanService>,
) -> Result<(), AppError> {
    state.set_peer_folder(&peer_id, &folder).await
}

#[tauri::command]
pub(crate) async fn get_receive_folder_settings(
    state: State<'_, LanService>,
) -> Result<ReceiveFolderSettingsResponse, AppError> {
    let settings = state.receive_settings().await;
    Ok(ReceiveFolderSettingsResponse {
        default_out_folder: settings.default_out_folder,
        peer_folders: settings.peer_folders,
        sort_by_date: settings.sort_by_date,
    })
}

#[tauri::command]
pub(crate) async fn set_receive_sort_by_date(
    enabled: bool,
    state: State<'_, LanService>,
) -> Result<(), AppError> {
    state.set_sort_by_date(enabled).await
}

#[tauri::command]
pub(crate) async fn set_device_alias(
    alias: String,
    state: State<'_, LanService>,
) -> Result<String, AppError> {
    state.set_alias(&alias).await
}

/// This device as other devices see it.
#[derive(Debug, Serialize)]
pub(crate) struct DeviceIdentityResponse {
    /// Device UUID, lowercase and hyphenated.
    pub(crate) id: String,
    pub(crate) alias: String,
    /// `desktop` or `mobile`.
    pub(crate) device_type: String,
}

#[tauri::command]
pub(crate) async fn get_device_identity(
    state: State<'_, LanService>,
) -> Result<DeviceIdentityResponse, AppError> {
    let identity = state.get_identity().await;
    Ok(DeviceIdentityResponse {
        id: identity.id.to_string(),
        alias: identity.alias,
        device_type: identity.device_type,
    })
}

#[derive(Serialize)]
pub(crate) struct StatusResponse {
    /// The LAN service is running with its transfer listener bound. False
    /// before `start_lan_service` succeeded and while the listener is down.
    pub(crate) ok: bool,
    pub(crate) app_version: String,
    pub(crate) local_ip: String,
}

#[tauri::command]
pub(crate) async fn get_status(state: State<'_, LanService>) -> Result<StatusResponse, AppError> {
    let local_ip = crate::discovery::netif::get_local_ipv4()
        .map(|ip| ip.to_string())
        .unwrap_or_else(|| "unknown".to_string());
    Ok(StatusResponse {
        ok: state.is_listening(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        local_ip,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        DeviceIdentityResponse, ReceiveFolderSettingsResponse, SendOutcome, StatusResponse,
        unit_meta, voice_for_send,
    };
    use crate::session::outbound::SendStatus;
    use crate::wire::frame::VoiceMeta;
    use serde_json::json;
    use std::collections::HashMap;

    #[test]
    fn command_results_keep_their_json_shape() {
        assert_eq!(
            serde_json::to_value(DeviceIdentityResponse {
                id: "550e8400-e29b-41d4-a716-446655440000".into(),
                alias: "Studio PC".into(),
                device_type: "desktop".into(),
            })
            .unwrap(),
            json!({
                "id": "550e8400-e29b-41d4-a716-446655440000",
                "alias": "Studio PC",
                "device_type": "desktop",
            })
        );
        for (status, name) in [
            (SendStatus::Delivered, "delivered"),
            (SendStatus::Sent, "sent"),
            (SendStatus::Unsupported, "unsupported"),
        ] {
            assert_eq!(
                serde_json::to_value(SendOutcome { status }).unwrap(),
                json!({"status": name})
            );
        }
        assert_eq!(
            serde_json::to_value(ReceiveFolderSettingsResponse {
                default_out_folder: "D:\\Inbox".into(),
                peer_folders: HashMap::from([("peer-a".to_string(), "E:\\FromA".to_string())]),
                sort_by_date: true,
            })
            .unwrap(),
            json!({
                "default_out_folder": "D:\\Inbox",
                "peer_folders": {"peer-a": "E:\\FromA"},
                "sort_by_date": true,
            })
        );
    }

    #[test]
    fn unit_metadata_drops_blank_ids_and_previews_without_a_quoted_message() {
        let meta = unit_meta(Some("m1".into()), Some("m0".into()), Some("earlier".into()));
        assert_eq!(meta.id.as_deref(), Some("m1"));
        assert_eq!(meta.reply_to.as_deref(), Some("m0"));
        assert_eq!(meta.reply_preview.as_deref(), Some("earlier"));

        // Blank values are the same as absent ones.
        let blank = unit_meta(
            Some("  ".into()),
            Some(String::new()),
            Some("orphan".into()),
        );
        assert_eq!(blank.id, None);
        assert_eq!(blank.reply_to, None);
        assert_eq!(blank.reply_preview, None, "a preview needs its message");

        // The preview is cut by characters, never inside one.
        let long = unit_meta(None, Some("m0".into()), Some("é".repeat(500)));
        assert_eq!(
            long.reply_preview.map(|text| text.chars().count()),
            Some(200)
        );
    }

    #[test]
    fn voice_metadata_is_sent_only_with_one_audio_file_within_bounds() {
        let voice = |duration_ms: u32| VoiceMeta {
            duration_ms,
            waveform: "gIA=".into(),
        };
        let one = |name: &str| vec![format!("C:\\data\\voice\\{name}")];
        assert_eq!(voice_for_send(&one("a.m4a"), None).unwrap(), None);
        assert_eq!(
            voice_for_send(&one("a.m4a"), Some(voice(1200))).unwrap(),
            Some(voice(1200))
        );
        assert!(voice_for_send(&one("a.txt"), Some(voice(1200))).is_err());
        assert!(voice_for_send(&one("a.m4a"), Some(voice(u32::MAX))).is_err());
        let two = [one("a.m4a"), one("b.m4a")].concat();
        assert!(voice_for_send(&two, Some(voice(1200))).is_err());
        // The frontend sends the wire shape.
        let parsed: VoiceMeta =
            serde_json::from_value(json!({"duration_ms": 1200, "waveform": "gIA="})).unwrap();
        assert_eq!(parsed, voice(1200));
    }

    #[test]
    fn status_keeps_its_json_shape() {
        assert_eq!(
            serde_json::to_value(StatusResponse {
                ok: true,
                app_version: "2.0.1".into(),
                local_ip: "192.168.1.10".into(),
            })
            .unwrap(),
            json!({"ok": true, "app_version": "2.0.1", "local_ip": "192.168.1.10"})
        );
    }
}
