//! The main window: bring it to the front, and its backdrop effect.

use tauri::{AppHandle, Manager};

use crate::error::AppError;
use crate::logging;

/// Bring the main window to the front: show it, restore it, focus it.
pub(crate) fn focus_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    logging::debug_on_err(window.show(), "show the main window");
    #[cfg(desktop)]
    logging::debug_on_err(window.unminimize(), "restore the main window");
    logging::debug_on_err(window.set_focus(), "focus the main window");
}

/// Windows: the acrylic (or Mica) backdrop behind the main window, or none.
/// Elsewhere nothing happens.
pub(crate) fn set_window_effect(handle: &AppHandle, enabled: bool) -> Result<(), AppError> {
    #[cfg(target_os = "windows")]
    {
        use crate::logging::debug_on_err;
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
