//! File commands: staging for a send, history copies, pasted media, voice
//! notes, the clipboard's and the file manager's file lists, Android content
//! URIs.

use tauri::ipc::{Request, Response};
use tauri::{AppHandle, Manager};

use super::ipc_body::{request_bytes, request_bytes_up_to, request_file_name, request_header};
use crate::error::AppError;
use crate::media::{content_uri, store, voice};
use crate::platform::{clipboard, shell};
use crate::service::LanService;

/// Save raw bytes (from frontend file read) to a temp file for sending.
/// Used on Android where content:// URIs can't be read directly by Rust.
/// Raw request body = file bytes; header `x-file-name` = URL-encoded name.
#[tauri::command]
pub(crate) async fn save_temp_for_send(
    request: Request<'_>,
    app: AppHandle,
) -> Result<String, AppError> {
    let name = request_file_name(&request);
    let data = request_bytes(&request)?;
    let cache_dir = app.path().app_cache_dir()?;
    let staged = app.state::<LanService>();
    let path = store::stage_for_send(&cache_dir, &name, &data, staged.staged_sends()).await?;
    Ok(path.to_string_lossy().to_string())
}

/// Save a durable local copy for message history previews.
/// Raw request body = file bytes; header `x-file-name` = URL-encoded name.
#[tauri::command]
pub(crate) async fn save_history_file(
    request: Request<'_>,
    app: AppHandle,
) -> Result<String, AppError> {
    let name = request_file_name(&request);
    let data = request_bytes(&request)?;
    let data_dir = app.path().app_data_dir()?;
    let path = store::save_history_copy(data_dir, &name, &data).await?;
    Ok(path.to_string_lossy().to_string())
}

/// Delete app-owned copies no message shows any more: only files inside
/// LanDrop's own media_history and voice-note folders.
#[tauri::command]
pub(crate) async fn delete_history_files(
    paths: Vec<String>,
    app: AppHandle,
) -> Result<(), AppError> {
    let data_dir = app.path().app_data_dir()?;
    store::delete_history_copies(data_dir, paths).await;
    Ok(())
}

/// Remove Android send-cache staging directories: those holding `paths`, or
/// without it every one no send still needs.
#[tauri::command]
pub(crate) async fn cleanup_send_cache(
    app: AppHandle,
    paths: Option<Vec<String>>,
) -> Result<(), AppError> {
    let cache_dir = app.path().app_cache_dir()?;
    let service = app.state::<LanService>();
    store::cleanup_send_cache(&cache_dir, paths.as_deref(), service.staged_sends()).await;
    Ok(())
}

/// Raw request body = media bytes; header `x-mime` = their MIME type
/// (image, video or audio). An unsupported type is rejected.
#[tauri::command]
pub(crate) async fn save_clipboard_image(
    request: Request<'_>,
    app: AppHandle,
) -> Result<String, AppError> {
    let bytes = request_bytes(&request)?;
    if bytes.is_empty() {
        return Err(AppError::invalid_input("Pasted image is empty"));
    }
    let mime = request_header(&request, "x-mime").unwrap_or_default();
    let cache_dir = app.path().app_cache_dir()?;
    let path = store::write_pasted_image(&cache_dir, &bytes, &mime).await?;
    Ok(path.to_string_lossy().to_string())
}

/// Store a recorded voice note in the app's voice-note folder and return its
/// path. Raw request body = the recording, at most 32 MiB; header `x-mime` =
/// the recorder's MIME type (AAC in MP4, Opus in WebM or Ogg).
#[tauri::command]
pub(crate) async fn save_voice_note(
    request: Request<'_>,
    app: AppHandle,
) -> Result<String, AppError> {
    let limit = usize::try_from(voice::MAX_VOICE_NOTE_BYTES).unwrap_or(usize::MAX);
    let bytes = request_bytes_up_to(&request, limit)?;
    let mime = request_header(&request, "x-mime").unwrap_or_default();
    let data_dir = app.path().app_data_dir()?;
    let path = voice::save_recording(&data_dir, &mime, &bytes).await?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub(crate) async fn get_clipboard_files() -> Result<Vec<String>, AppError> {
    clipboard::clipboard_files().await
}

/// The files selected in the foreground Explorer window (Windows), or the
/// files copied in the file manager elsewhere.
#[tauri::command]
pub(crate) async fn get_explorer_selection() -> Result<Vec<String>, AppError> {
    shell::file_manager_selection().await
}

/// Android: the bytes behind a `content://` URI from the system picker, as a
/// raw response. Any other URI or path is refused.
#[tauri::command]
pub(crate) async fn read_content_uri(uri: String, app: AppHandle) -> Result<Response, AppError> {
    Ok(Response::new(content_uri::read(&app, &uri).await?))
}
