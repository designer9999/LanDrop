//! The tray (desktop): its menu, minimise-to-tray on close, and Quit, which
//! lets receives in flight clean up before the process exits.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Manager;

use super::window::focus_main_window;
use crate::logging;
use crate::service::{LanService, QUIT_CLEANUP_GRACE};

/// When true, the app is actually quitting — don't intercept CloseRequested.
static QUITTING: AtomicBool = AtomicBool::new(false);

/// Add the tray icon and its menu, and keep the main window in the tray when
/// it is closed.
pub(crate) fn install(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    use tauri::tray::TrayIconBuilder;

    let show = MenuItemBuilder::with_id("show", "Show LanDrop").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "Quit").build(app)?;
    let menu = MenuBuilder::new(app)
        .item(&show)
        .separator()
        .item(&quit)
        .build()?;

    // Dedicated full-canvas 64px artwork avoids inheriting launcher
    // padding and provides enough source pixels up to 400% Windows
    // tray scaling. Embed it: runtime paths break in AppImage.
    let icon = tauri::image::Image::from_bytes(include_bytes!("../../icons/64x64.png"))?;

    let _tray = TrayIconBuilder::with_id("main-tray")
        .icon(icon)
        .tooltip("LanDrop")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => focus_main_window(app),
            "quit" => {
                QUITTING.store(true, Ordering::SeqCst);
                if let Some(tray) = app.tray_by_id("main-tray") {
                    logging::debug_on_err(tray.set_visible(false), "hide the tray icon");
                }
                if let Some(win) = app.get_webview_window("main") {
                    logging::debug_on_err(win.hide(), "hide the main window");
                }
                // Receives in flight are cancelled first and get a
                // bounded moment to delete their part files; the
                // senders see their connections close. Then exit.
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(service) = app.try_state::<LanService>() {
                        service.shutdown(QUIT_CLEANUP_GRACE).await;
                    }
                    app.exit(0);
                });
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let tauri::tray::TrayIconEvent::DoubleClick { .. } = event {
                focus_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    // Minimize to tray on close (unless actually quitting)
    if let Some(win) = app.get_webview_window("main") {
        win.on_window_event(move |event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if QUITTING.load(Ordering::SeqCst) {
                    return;
                }
                api.prevent_close();
                if let Some(w) = _tray.app_handle().get_webview_window("main") {
                    logging::debug_on_err(w.hide(), "hide the main window");
                }
            }
        });
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn tray_artwork_fills_canvas_and_has_transparent_corners() {
        let icon = image::load_from_memory(include_bytes!("../../icons/64x64.png"))
            .expect("tray PNG must decode")
            .to_rgba8();
        assert_eq!(icon.dimensions(), (64, 64));
        for (x, y) in [(0, 0), (63, 0), (0, 63), (63, 63)] {
            assert!(icon.get_pixel(x, y)[3] < 16, "corner must be transparent");
        }
        for (x, y) in [(32, 0), (32, 63), (0, 32), (63, 32)] {
            let pixel = icon.get_pixel(x, y);
            assert!(pixel[3] >= 240, "tile must reach every canvas edge");
            assert!(pixel[0] > 200 && pixel[1] < 130 && pixel[2] < 80);
        }
        assert_eq!(
            include_bytes!("../../icons/128x128.png").as_slice(),
            include_bytes!("../../../public/app-icon.png").as_slice(),
            "in-app and native notification branding must match"
        );
    }

    #[test]
    fn windows_icon_includes_small_and_large_frames() {
        let bytes = include_bytes!("../../icons/icon.ico");
        assert_eq!(&bytes[..4], &[0, 0, 1, 0]);
        let count = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
        assert!(bytes.len() >= 6 + count * 16);
        let dimensions: Vec<u16> = (0..count)
            .map(|index| {
                let entry = 6 + index * 16;
                assert_eq!(bytes[entry], bytes[entry + 1], "ICO frame must be square");
                match bytes[entry] {
                    0 => 256,
                    size => u16::from(size),
                }
            })
            .collect();
        for required in [16, 24, 32, 48, 64, 256] {
            assert!(dimensions.contains(&required), "missing {required}px frame");
        }
    }
}
