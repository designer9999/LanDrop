//! The app around the LAN service: process environment, startup, the tray
//! and the main window.

#[cfg(desktop)]
mod tray;
pub(crate) mod window;

use tauri::Manager;

use crate::identity::DeviceIdentity;
#[cfg(target_os = "android")]
use crate::logging;
use crate::service::LanService;
use crate::store::History;
use crate::store::history::HISTORY_FILE;

/// Before anything else runs.
pub(crate) fn prepare_environment() {
    // Linux Wayland: force native Wayland backend for sharp fractional scaling.
    // WebKitGTK's DMA-BUF renderer crashes on NVIDIA + Wayland — disable it.
    //
    // NOTE: AppImage's linuxdeploy-plugin-gtk hook exports GDK_BACKEND=x11 BEFORE
    // this binary runs. We must FORCE-override when on a Wayland session, ignoring
    // whatever the AppRun script set.
    #[cfg(target_os = "linux")]
    {
        if crate::platform::is_wayland_session() {
            // Always set, even if AppImage hook set it to x11.
            // SAFETY: this is the first statement of `run`, called from `main`
            // before the Tauri builder exists, so no other thread can be
            // reading or writing the process environment yet.
            #[expect(unsafe_code, reason = "environment must be set before GTK starts")]
            unsafe {
                std::env::set_var("GDK_BACKEND", "wayland");
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
            }
        }
    }
}

/// Startup: the plugins that need the app, the LAN service, the message
/// history, cache maintenance, the launch arguments, the Android notification
/// channel and the tray.
#[expect(
    clippy::expect_used,
    reason = "startup cannot continue without an app data dir"
)]
pub(crate) fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // Updater plugin — desktop only (not available on mobile)
    #[cfg(desktop)]
    app.handle()
        .plugin(tauri_plugin_updater::Builder::new().build())?;

    // Window state — skip on Wayland (compositors like Hyprland/Sway don't
    // support saving window position, so the plugin just thrashes for nothing)
    #[cfg(desktop)]
    {
        let skip_window_state = crate::platform::is_wayland_session();
        if !skip_window_state {
            app.handle()
                .plugin(tauri_plugin_window_state::Builder::default().build())?;
        }
    }

    // Load device identity and create LAN service
    let handle = app.handle().clone();
    let data_dir = app.path().app_data_dir().expect("app data dir");
    let identity = DeviceIdentity::load_or_create(&data_dir);

    // The message history opens on the blocking pool; a command that comes
    // first waits for it. Keep private media for one more launch when Android
    // has pending update drafts. Check before the webview can consume them.
    let history = History::new(data_dir.join(HISTORY_FILE));
    app.manage(history.clone());
    let started = std::time::SystemTime::now();
    let voice_directory = crate::media::voice::voice_directory(&data_dir);
    #[cfg(target_os = "android")]
    let restoring_drafts = voice_directory
        .with_file_name("update-drafts-v1.json")
        .try_exists()
        .unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        history.open_now();
        #[cfg(target_os = "android")]
        if restoring_drafts {
            return;
        }
        let removed = history.sweep_private_drafts(&voice_directory, started);
        if removed > 0 {
            tracing::info!(removed, "deleted private draft files that no message shows");
        }
    });

    app.manage(LanService::new(handle, identity, data_dir));

    // Cache maintenance. Files staged for a send cannot outlive the
    // process that staged them, so the send cache is emptied before
    // any command can stage a new one. Thumbnails and pasted media
    // are bounded by age and size, off the startup path.
    if let Ok(cache_dir) = app.path().app_cache_dir() {
        crate::media::store::clear_send_cache(&cache_dir);
        tauri::async_runtime::spawn_blocking(move || {
            crate::media::thumbnails::prune_media_caches(&cache_dir);
        });
    }
    crate::notifications::handle_launch_args(
        app.handle(),
        std::env::args_os()
            .skip(1)
            .filter_map(|arg| arg.into_string().ok()),
    );

    #[cfg(target_os = "android")]
    {
        use tauri_plugin_notification::{Channel, Importance, NotificationExt, Visibility};
        logging::warn_on_err(
            app.notification().create_channel(
                Channel::builder("landrop-incoming-v2", "LanDrop incoming")
                    .description("Incoming LanDrop files and messages")
                    .importance(Importance::High)
                    .visibility(Visibility::Private)
                    .vibration(true)
                    .build(),
            ),
            "create the Android notification channel",
        );
    }

    #[cfg(desktop)]
    tray::install(app)?;

    Ok(())
}

/// What the webview may use when a page asks: the microphone, for voice
/// notes. Everything else keeps the platform's default (WebView2's prompt,
/// WebKit's refusal).
#[cfg(desktop)]
pub(crate) fn webview_permission(
    kind: tauri::webview::PermissionKind,
) -> tauri::webview::PermissionResponse {
    use tauri::webview::{PermissionKind, PermissionResponse};
    match kind {
        PermissionKind::Microphone => PermissionResponse::Allow,
        _ => PermissionResponse::Default,
    }
}

#[cfg(all(test, desktop))]
mod tests {
    use tauri::webview::{PermissionKind, PermissionResponse};

    #[test]
    fn the_webview_may_use_the_microphone_and_nothing_else_is_granted() {
        assert!(matches!(
            super::webview_permission(PermissionKind::Microphone),
            PermissionResponse::Allow
        ));
        for kind in [
            PermissionKind::Camera,
            PermissionKind::Geolocation,
            PermissionKind::Notifications,
            PermissionKind::DisplayCapture,
        ] {
            assert!(matches!(
                super::webview_permission(kind),
                PermissionResponse::Default
            ));
        }
    }
}
