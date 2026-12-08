//! Message history commands, and the two operations on the frontend's state
//! file (`app-state.json`) that its migration and recovery need.

use std::path::PathBuf;

use serde_json::Value;
use serde_json::value::RawValue;
use tauri::{AppHandle, State};

use crate::error::AppError;
use crate::store::history::{HistoryStats, ImportOutcome};
use crate::store::{History, HistoryLoad, app_state, unix_seconds};

/// Every stored message, oldest first.
#[tauri::command]
pub(crate) async fn history_load(history: State<'_, History>) -> Result<HistoryLoad, AppError> {
    history.load().await
}

/// One change in one transaction: `deletes` removed, then `upserts` stored.
#[tauri::command]
pub(crate) async fn history_apply(
    history: State<'_, History>,
    upserts: Vec<Value>,
    deletes: Vec<String>,
) -> Result<(), AppError> {
    history.apply(upserts, deletes).await
}

/// The one-time import of the messages `app-state.json` held.
#[tauri::command]
pub(crate) async fn history_import_legacy(
    history: State<'_, History>,
    messages: Vec<Value>,
) -> Result<ImportOutcome, AppError> {
    history.import_legacy(messages).await
}

#[tauri::command]
pub(crate) async fn history_stats(history: State<'_, History>) -> Result<HistoryStats, AppError> {
    history.stats().await
}

/// A page of one conversation, oldest first: the latest `limit` messages,
/// or with `before` (a message id) the ones just older than it.
#[tauri::command]
pub(crate) async fn history_load_conversation(
    history: State<'_, History>,
    peer_id: String,
    before: Option<String>,
    limit: u32,
) -> Result<Vec<Box<RawValue>>, AppError> {
    history.load_conversation(peer_id, before, limit).await
}

/// Copy `app-state.json` to `app-state.v2.backup.json` beside it, unless that
/// backup exists. Resolves with whether a copy was written.
#[tauri::command]
pub(crate) async fn backup_app_state_file(app: AppHandle) -> Result<bool, AppError> {
    let state_file = app_state_file(&app)?;
    tokio::task::spawn_blocking(move || app_state::backup(&state_file)).await?
}

/// Move an unreadable `app-state.json` aside to
/// `app-state.json.unreadable-<unix-seconds>`. Resolves with its new path, or
/// null when there is no file; rejects when the file can be read.
#[tauri::command]
pub(crate) async fn quarantine_app_state_file(app: AppHandle) -> Result<Option<String>, AppError> {
    let state_file = app_state_file(&app)?;
    let moved = tokio::task::spawn_blocking(move || {
        app_state::quarantine_unreadable(&state_file, unix_seconds())
    })
    .await??;
    Ok(moved.map(|path| path.to_string_lossy().into_owned()))
}

/// Where the store plugin keeps `app-state.json`, resolved the plugin's way.
fn app_state_file(app: &AppHandle) -> Result<PathBuf, AppError> {
    tauri_plugin_store::resolve_store_path(app, app_state::APP_STATE_FILE)
        .map_err(|error| AppError::internal(format!("Could not locate app-state.json: {error}")))
}
