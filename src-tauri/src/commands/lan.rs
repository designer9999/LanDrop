//! LAN commands: the service, sending, receive folders, this device.

use serde::Serialize;
use std::collections::HashMap;
use tauri::State;

use crate::error::AppError;
use crate::service::LanService;
use crate::session::outbound::{SendStatus, UnitMeta};
use crate::wire::frame::ChatEvent;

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

#[tauri::command]
pub(crate) async fn lan_send_files(
    peer_id: String,
    paths: Vec<String>,
    peer_ip: Option<String>,
    message_id: Option<String>,
    reply_to: Option<String>,
    reply_preview: Option<String>,
    state: State<'_, LanService>,
) -> Result<SendOutcome, AppError> {
    let status = state
        .send_files(
            &peer_id,
            peer_ip.as_deref(),
            &paths,
            unit_meta(message_id, reply_to, reply_preview),
        )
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
    state.set_default_folder(&folder).await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn set_peer_out_folder(
    peer_id: String,
    folder: String,
    state: State<'_, LanService>,
) -> Result<(), AppError> {
    state.set_peer_folder(&peer_id, &folder).await;
    Ok(())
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
    state.set_sort_by_date(enabled).await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn set_device_alias(
    alias: String,
    state: State<'_, LanService>,
) -> Result<String, AppError> {
    Ok(state.set_alias(&alias).await)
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
        unit_meta,
    };
    use crate::session::outbound::SendStatus;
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
