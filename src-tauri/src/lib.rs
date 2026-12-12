// Tests index fixtures and discard results freely. The same code is linted in
// full when it is built without `cfg(test)`.
#![cfg_attr(
    test,
    allow(
        clippy::indexing_slicing,
        clippy::string_slice,
        clippy::let_underscore_must_use
    )
)]

mod app;
mod commands;
mod discovery;
mod error;
mod events;
mod identity;
mod logging;
mod media;
mod notifications;
mod platform;
mod receive;
mod service;
mod session;
mod settings;
mod store;
#[cfg(test)]
mod test_support;
mod wire;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[expect(
    clippy::expect_used,
    reason = "the app cannot run without its event loop"
)]
pub fn run() {
    // Updater dependencies can also enable rustls' ring backend. Choose a
    // process default before any plugin starts. Peer sessions have their own
    // stricter TLS 1.3 configuration, independent of this default.
    let _already_installed =
        tokio_rustls::rustls::crypto::aws_lc_rs::default_provider().install_default();
    app::prepare_environment();
    logging::init();

    let mut builder = tauri::Builder::default().manage(notifications::NotificationState::default());

    // Single instance — desktop only and must be first plugin. If app is already
    // running, focus the existing window instead of opening a second instance.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            notifications::handle_launch_args(app, args);
            crate::app::window::focus_main_window(app);
        }));
    }

    builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init());

    // Android-only file helper plugin (FileProvider open, content URI name resolution)
    #[cfg(target_os = "android")]
    {
        builder = builder.plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("file-helper")
                .setup(|app, api| {
                    use tauri::Manager;

                    let helper = api.register_android_plugin(
                        "io.github.designer9999.landrop",
                        "FileHelperPlugin",
                    )?;
                    app.manage(helper);
                    Ok(())
                })
                .build(),
        );
    }

    // Voice notes: the webview may use the microphone. Every recording starts
    // with the user's click on the record button, which is the consent; the
    // operating system's own microphone setting (and the macOS prompt) still
    // applies. Without this, WebKitGTK refuses every capture request. Android
    // keeps its own runtime-permission flow in the generated WebChromeClient.
    #[cfg(desktop)]
    {
        builder = builder.on_permission_request(|_, kind| app::webview_permission(kind));
    }

    // Global shortcut plugin — desktop only
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());
    }

    builder
        .setup(app::setup)
        .invoke_handler(tauri::generate_handler![
            commands::get_status,
            commands::start_lan_service,
            commands::refresh_lan_discovery,
            commands::forget_peer_key,
            commands::lan_send_text,
            commands::lan_send_files,
            commands::lan_send_chat_event,
            commands::lan_cancel_transfer,
            commands::allow_media_paths,
            commands::set_default_out_folder,
            commands::set_peer_out_folder,
            commands::set_receive_sort_by_date,
            commands::get_receive_folder_settings,
            commands::set_device_alias,
            commands::get_device_identity,
            commands::get_file_info,
            commands::show_in_explorer,
            commands::get_thumbnail,
            commands::get_platform_info,
            commands::save_clipboard_image,
            commands::save_voice_note,
            commands::get_clipboard_files,
            commands::read_file_preview,
            commands::set_mica,
            commands::get_explorer_selection,
            commands::open_file,
            commands::open_url,
            commands::open_chat_link,
            commands::firewall_status,
            commands::allow_through_firewall,
            commands::save_temp_for_send,
            commands::save_history_file,
            commands::delete_history_files,
            commands::cleanup_send_cache,
            commands::read_content_uri,
            commands::show_native_notification,
            commands::take_notification_activations,
            commands::history_load,
            commands::history_apply,
        ])
        .run(tauri::generate_context!())
        .expect("error while running LanDrop");
}
