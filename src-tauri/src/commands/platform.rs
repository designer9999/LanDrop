//! Platform/status queries and window effects.

use serde::Serialize;

use crate::error::AppError;

/// True when running inside a Wayland session (always false off Linux).
pub(crate) fn is_wayland_session() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::env::var("WAYLAND_DISPLAY").is_ok()
            || std::env::var("XDG_SESSION_TYPE").is_ok_and(|v| v == "wayland")
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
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
pub(crate) async fn get_status(
    state: tauri::State<'_, crate::lan::LanService>,
) -> Result<StatusResponse, AppError> {
    let local_ip = get_local_ip_inner();
    Ok(StatusResponse {
        ok: state.is_listening(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        local_ip,
    })
}

/// What this platform can do, so the UI can hide what would not work.
#[derive(Debug, Serialize)]
pub(crate) struct PlatformInfo {
    /// `std::env::consts::OS`: `windows`, `macos`, `linux`, `android`, …
    pub(crate) os: &'static str,
    pub(crate) is_wayland: bool,
    /// Wayland's security model blocks global hotkeys.
    pub(crate) supports_global_hotkeys: bool,
    /// Wayland compositors do not let an app place its own window.
    pub(crate) supports_window_state_persistence: bool,
}

impl PlatformInfo {
    fn for_session(is_wayland: bool) -> Self {
        Self {
            os: std::env::consts::OS,
            is_wayland,
            supports_global_hotkeys: !is_wayland,
            supports_window_state_persistence: !is_wayland,
        }
    }
}

/// Returns platform info so the UI can disable features that don't work
/// (e.g. global hotkeys are blocked by Wayland's security model)
#[tauri::command]
pub(crate) async fn get_platform_info() -> Result<PlatformInfo, AppError> {
    Ok(PlatformInfo::for_session(is_wayland_session()))
}

fn get_local_ip_inner() -> String {
    crate::lan::discovery::get_local_ipv4()
        .map(|ip| ip.to_string())
        .unwrap_or_else(|| "unknown".to_string())
}

#[tauri::command]
pub(crate) async fn set_mica(handle: tauri::AppHandle, enabled: bool) -> Result<(), AppError> {
    #[cfg(target_os = "windows")]
    {
        use crate::logging::debug_on_err;
        use tauri::Manager;
        let window = handle
            .get_webview_window("main")
            .ok_or_else(|| AppError::internal("No main window"))?;
        // Window effects are cosmetic: a Windows build without them keeps
        // the plain background.
        if enabled {
            // Minimal tint — let CSS control the darkness
            let tint: window_vibrancy::Color = (0, 0, 0, 1);
            if window_vibrancy::apply_acrylic(&window, Some(tint)).is_err() {
                debug_on_err(
                    window_vibrancy::apply_mica(&window, Some(true)),
                    "apply the Mica window effect",
                );
            }
        } else {
            debug_on_err(
                window_vibrancy::clear_acrylic(&window),
                "clear the acrylic window effect",
            );
            debug_on_err(
                window_vibrancy::clear_mica(&window),
                "clear the Mica window effect",
            );
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (handle, enabled);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{PlatformInfo, StatusResponse};
    use serde_json::json;

    #[test]
    fn platform_info_keeps_its_json_shape() {
        assert_eq!(
            serde_json::to_value(PlatformInfo::for_session(false)).unwrap(),
            json!({
                "os": std::env::consts::OS,
                "is_wayland": false,
                "supports_global_hotkeys": true,
                "supports_window_state_persistence": true,
            })
        );
        // On Wayland neither global hotkeys nor window placement work.
        assert_eq!(
            serde_json::to_value(PlatformInfo::for_session(true)).unwrap(),
            json!({
                "os": std::env::consts::OS,
                "is_wayland": true,
                "supports_global_hotkeys": false,
                "supports_window_state_persistence": false,
            })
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
