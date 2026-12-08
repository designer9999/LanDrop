//! Notification commands: actionable native notifications and the
//! activations the frontend has not taken yet.

use tauri::{AppHandle, State};

use crate::error::AppError;
use crate::notifications::{self, NativeNotification, NotificationActivation, NotificationState};

/// Listen first, then drain; de-duplicate the event/drain overlap by activation ID.
#[tauri::command]
pub(crate) fn take_notification_activations(
    state: State<'_, NotificationState>,
) -> Result<Vec<NotificationActivation>, AppError> {
    state.take_activations()
}

#[tauri::command]
pub(crate) async fn show_native_notification(
    app: AppHandle,
    notification: NativeNotification,
) -> Result<(), AppError> {
    notifications::show(&app, notification).await
}
