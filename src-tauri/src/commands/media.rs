//! Media commands: the asset scope, thumbnails, file info and previews.

use tauri::AppHandle;

use crate::error::AppError;
use crate::media::preview::{self, FileInfo, FilePreview};
use crate::media::{scope, thumbnails};

/// Make exact media files readable through the asset protocol. Returns the
/// input paths allowed.
#[tauri::command]
pub(crate) async fn allow_media_paths(
    paths: Vec<String>,
    app: AppHandle,
) -> Result<Vec<String>, AppError> {
    scope::allow_media_paths(&app, paths).await
}

/// Path of a cached thumbnail (allowed in the asset scope), or `None`.
#[tauri::command]
pub(crate) async fn get_thumbnail(
    path: String,
    max_px: Option<u32>,
    app: AppHandle,
) -> Result<Option<String>, AppError> {
    thumbnails::thumbnail_for(&app, path, max_px).await
}

#[tauri::command]
pub(crate) async fn get_file_info(path: String) -> Result<FileInfo, AppError> {
    preview::file_info(path).await
}

#[tauri::command]
pub(crate) async fn read_file_preview(
    path: String,
    max_lines: Option<usize>,
) -> Result<FilePreview, AppError> {
    preview::read_preview(path, max_lines).await
}
