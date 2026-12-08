//! Message history commands.

use serde_json::Value;
use tauri::State;

use crate::error::AppError;
use crate::store::{History, HistoryLoad};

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
