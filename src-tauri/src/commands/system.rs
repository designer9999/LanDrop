//! System commands: platform support, window effects, the file manager,
//! links, and the Windows firewall helper.

use tauri::AppHandle;

use crate::app::window;
use crate::error::AppError;
use crate::platform::windows::firewall::{self, FirewallStatus};
use crate::platform::{self, PlatformInfo, shell};

/// Returns platform info so the UI can disable features that don't work
/// (e.g. global hotkeys are blocked by Wayland's security model)
#[tauri::command]
pub(crate) async fn get_platform_info() -> Result<PlatformInfo, AppError> {
    Ok(platform::platform_info())
}

#[tauri::command]
pub(crate) async fn set_mica(handle: AppHandle, enabled: bool) -> Result<(), AppError> {
    window::set_window_effect(&handle, enabled)
}

#[tauri::command]
pub(crate) async fn show_in_explorer(path: String) -> Result<bool, AppError> {
    shell::show_in_file_manager(path).await
}

/// Open a file with the system's default handler
#[tauri::command]
pub(crate) async fn open_file(path: String, app: AppHandle) -> Result<(), AppError> {
    shell::open_file(&app, &path)
}

#[tauri::command]
pub(crate) async fn open_url(url: String, app: AppHandle) -> Result<(), AppError> {
    shell::open_url(&app, &url)
}

/// Open a link the user clicked in a chat message in the default browser.
#[tauri::command]
pub(crate) async fn open_chat_link(url: String, app: AppHandle) -> Result<(), AppError> {
    shell::open_chat_link(&app, &url)
}

#[tauri::command]
pub(crate) async fn firewall_status() -> FirewallStatus {
    firewall::status().await
}

/// Ask Windows (UAC) to add LanDrop's inbound rules. Rejects with "cancelled"
/// when the user declines the prompt.
#[tauri::command]
pub(crate) async fn allow_through_firewall() -> Result<(), AppError> {
    firewall::allow_inbound().await
}
