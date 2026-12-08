//! Shell integration: reveal in file manager, open files/URLs, and the
//! Windows Explorer selection (COM).

use std::path::PathBuf;

use crate::error::AppError;

#[cfg(target_os = "linux")]
use super::clipboard::linux_clipboard_files;
#[cfg(target_os = "macos")]
use super::clipboard::macos_clipboard_files;

#[tauri::command]
pub(crate) async fn show_in_explorer(path: String) -> Result<bool, AppError> {
    // Spawns child processes (and on Linux a dbus-send with a 2 s reply
    // timeout) — keep it off the async runtime workers.
    tokio::task::spawn_blocking(move || show_in_explorer_blocking(path)).await?
}

fn show_in_explorer_blocking(path: String) -> Result<bool, AppError> {
    let requested = PathBuf::from(path);
    let target = if requested.exists() {
        requested
    } else if let Some(parent) = requested.parent().filter(|parent| parent.exists()) {
        parent.to_path_buf()
    } else {
        return Err(AppError::invalid_input("Path does not exist"));
    };

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // Strip UNC prefix (\\?\) from canonicalized paths — Explorer can't handle them
        let path_str = target
            .canonicalize()
            .ok()
            .map(|p| {
                let s = p.to_string_lossy().to_string();
                s.strip_prefix(r"\\?\").map(|s| s.to_string()).unwrap_or(s)
            })
            .unwrap_or_else(|| target.to_string_lossy().to_string());

        if target.is_file() {
            // /select, must be one comma-separated argument
            std::process::Command::new("explorer")
                .raw_arg(format!("/select,\"{}\"", path_str))
                .spawn()?;
        } else {
            std::process::Command::new("explorer")
                .arg(&path_str)
                .spawn()?;
        }
    }

    #[cfg(target_os = "macos")]
    {
        let path_str = target.to_string_lossy().to_string();
        if target.is_file() {
            // -R reveals (selects) the file in Finder
            crate::logging::debug_on_err(
                std::process::Command::new("open")
                    .args(["-R", &path_str])
                    .spawn(),
                "reveal the file in Finder",
            );
        } else {
            crate::logging::debug_on_err(
                std::process::Command::new("open").arg(&path_str).spawn(),
                "open the folder in Finder",
            );
        }
    }

    #[cfg(target_os = "linux")]
    {
        let path_str = target.to_string_lossy().to_string();
        let parent = target
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| path_str.clone());

        let to_uri = |path: &str| -> String {
            let encoded = path
                .split('/')
                .map(|seg| urlencoding::encode(seg).into_owned())
                .collect::<Vec<_>>()
                .join("/");
            format!("file://{}", encoded)
        };

        // Build a clean Command — strip AppImage's LD_LIBRARY_PATH and
        // similar vars that break native file managers when spawned from
        // inside an AppImage (loads incompatible bundled libs).
        let clean_cmd = |bin: &str| -> std::process::Command {
            let mut c = std::process::Command::new(bin);
            for var in [
                "LD_LIBRARY_PATH",
                "LD_PRELOAD",
                "GST_PLUGIN_PATH",
                "GST_PLUGIN_SYSTEM_PATH",
                "GST_PLUGIN_SCANNER",
                "GTK_PATH",
                "GIO_MODULE_DIR",
                "GIO_EXTRA_MODULES",
                "GDK_PIXBUF_MODULE_FILE",
                "GDK_PIXBUF_MODULEDIR",
                "QT_PLUGIN_PATH",
                "PYTHONHOME",
                "PYTHONPATH",
            ] {
                // Restore from original if AppRun saved it; else just remove it
                if let Ok(orig) = std::env::var(format!("APPIMAGE_ORIG_{}", var)) {
                    c.env(var, orig);
                } else {
                    c.env_remove(var);
                }
            }
            c
        };

        let try_spawn =
            |bin: &str, args: &[&str]| -> bool { clean_cmd(bin).args(args).spawn().is_ok() };

        let mut tried: Vec<String> = Vec::new();
        let mut record = |bin: &str, ok: bool| {
            tried.push(format!("{}={}", bin, if ok { "ok" } else { "fail" }));
            ok
        };

        if target.is_file() {
            let file_uri = to_uri(&path_str);
            let dbus_arg = format!("array:string:{}", file_uri);

            // 1. DBus FileManager1 ShowItems — wait for reply with --print-reply
            //    so we know if a file manager actually responded
            let dbus_ok = clean_cmd("dbus-send")
                .args([
                    "--session",
                    "--print-reply",
                    "--reply-timeout=2000",
                    "--dest=org.freedesktop.FileManager1",
                    "/org/freedesktop/FileManager1",
                    "org.freedesktop.FileManager1.ShowItems",
                    &dbus_arg,
                    "string:",
                ])
                .output()
                .is_ok_and(|o| o.status.success());

            if record("dbus-FileManager1", dbus_ok) {
                return Ok(true);
            }

            let opened = record("nautilus", try_spawn("nautilus", &[&file_uri]))
                || record("dolphin", try_spawn("dolphin", &["--select", &path_str]))
                || record("nemo", try_spawn("nemo", &[&path_str]))
                || record("thunar", try_spawn("thunar", &[&parent]))
                || record("pcmanfm", try_spawn("pcmanfm", &[&parent]))
                || record("gio", try_spawn("gio", &["open", &parent]))
                || record("xdg-open", try_spawn("xdg-open", &[&parent]));

            if !opened {
                return Err(AppError::platform(format!(
                    "No file manager succeeded. Tried: [{}]. \
                     Install nautilus, dolphin, nemo, thunar, pcmanfm, glib2 (gio), or xdg-utils.",
                    tried.join(", ")
                )));
            }
        } else if !try_spawn("xdg-open", &[&path_str]) && !try_spawn("gio", &["open", &path_str]) {
            return Err(AppError::platform(
                "xdg-open or gio not found. Install xdg-utils or glib2.",
            ));
        }
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = target;
    }

    Ok(true)
}

/// Get currently selected files from the active Windows Explorer window via native COM.
/// Uses IShellWindows → IWebBrowser2 → IShellBrowser → IFolderView2 → IShellItemArray.
#[tauri::command]
pub(crate) async fn get_explorer_selection() -> Result<Vec<String>, AppError> {
    #[cfg(target_os = "windows")]
    {
        // COM shell objects require STA — run on a dedicated thread
        let (tx, rx) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || {
            let result = explorer_selection_com();
            if tx.send(result).is_err() {
                // The command was abandoned; nobody is waiting for the answer.
                tracing::debug!("the Explorer selection was read but no longer wanted");
            }
        });
        rx.await
            .map_err(|_| AppError::internal("Thread join failed"))?
    }
    #[cfg(target_os = "linux")]
    {
        // No "active file manager selection" concept on Linux — fall back to
        // clipboard files (user copies in their file manager, then triggers send)
        Ok(tokio::task::spawn_blocking(linux_clipboard_files).await?)
    }
    #[cfg(target_os = "macos")]
    {
        Ok(tokio::task::spawn_blocking(macos_clipboard_files).await?)
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        Ok(vec![])
    }
}

#[cfg(target_os = "windows")]
fn com_error(error: windows::core::Error) -> AppError {
    AppError::platform(error.to_string())
}

#[cfg(target_os = "windows")]
#[expect(unsafe_code, reason = "COM shell interop requires unsafe FFI")]
fn explorer_selection_com() -> Result<Vec<String>, AppError> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{
        CLSCTX_ALL, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
        IServiceProvider,
    };
    use windows::Win32::UI::Shell::{
        IFolderView2, IShellBrowser, IShellItem, IShellItemArray, IShellView, IShellWindows,
        IWebBrowser2, SID_STopLevelBrowser, SIGDN_FILESYSPATH, ShellWindows,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    use windows::core::Interface as _;

    unsafe {
        // A failure here shows up in the first COM call below.
        crate::logging::debug_on_err(
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok(),
            "initialise COM for the Explorer selection",
        );

        let result = (|| -> Result<Vec<String>, AppError> {
            let shell_windows: IShellWindows =
                CoCreateInstance(&ShellWindows, None, CLSCTX_ALL).map_err(com_error)?;

            let fg_hwnd = GetForegroundWindow();
            let count = shell_windows.Count().map_err(com_error)?;

            for i in 0..count {
                // Build VARIANT with VT_I4 for the index
                let v = windows::Win32::System::Variant::VARIANT::from(i);

                let Ok(disp) = shell_windows.Item(&v) else {
                    continue;
                };
                let Ok(wb) = disp.cast::<IWebBrowser2>() else {
                    continue;
                };
                let Ok(hwnd_val) = wb.HWND() else { continue };

                let wnd = HWND(hwnd_val.0 as *mut _);
                if wnd != fg_hwnd {
                    continue;
                }

                let sp: IServiceProvider = wb.cast().map_err(com_error)?;
                let sb: IShellBrowser =
                    sp.QueryService(&SID_STopLevelBrowser).map_err(com_error)?;
                let sv: IShellView = sb.QueryActiveShellView().map_err(com_error)?;
                let fv: IFolderView2 = sv.cast().map_err(com_error)?;
                let selection: IShellItemArray = fv.GetSelection(false).map_err(com_error)?;
                let n = selection.GetCount().map_err(com_error)?;

                let mut paths = Vec::with_capacity(n as usize);
                for j in 0..n {
                    let item: IShellItem = match selection.GetItemAt(j) {
                        Ok(v) => v,
                        Err(_) => continue,
                    };
                    let name_ptr: windows::core::PWSTR =
                        match item.GetDisplayName(SIGDN_FILESYSPATH) {
                            Ok(v) => v,
                            Err(_) => continue,
                        };
                    let result = name_ptr.to_string();
                    // Free COM-allocated PWSTR to prevent memory leak
                    windows::Win32::System::Com::CoTaskMemFree(Some(name_ptr.0 as *const _));
                    if let Ok(s) = result
                        && !s.is_empty()
                    {
                        paths.push(s);
                    }
                }
                return Ok(paths);
            }
            Ok(vec![])
        })();

        CoUninitialize();
        result
    }
}

/// Open a file with the system's default handler
#[tauri::command]
pub(crate) async fn open_file(path: String, app: tauri::AppHandle) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let target = PathBuf::from(&path);

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if !target.exists() {
            return Err(AppError::invalid_input("open_file: path does not exist"));
        }
        if !target.is_dir() {
            return Err(AppError::invalid_input(
                "open_file: desktop open is restricted to folders",
            ));
        }
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = target;
    }

    app.opener()
        .open_path(&path, None::<&str>)
        .map_err(|e| AppError::platform(format!("open_file: {e}")))
}

#[tauri::command]
pub(crate) async fn open_url(url: String, app: tauri::AppHandle) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;

    let parsed =
        tauri::Url::parse(&url).map_err(|_| AppError::invalid_input("open_url: invalid URL"))?;
    if parsed.scheme() != "https" || parsed.host_str() != Some("github.com") {
        return Err(AppError::invalid_input(
            "open_url: only https://github.com links are allowed",
        ));
    }

    app.opener()
        .open_url(parsed, None::<&str>)
        .map_err(|e| AppError::platform(format!("open_url: {e}")))
}

const MAX_CHAT_LINK_BYTES: usize = 2048;

/// Accept only plain web links from chat text: `http`/`https`, a host, no
/// embedded credentials, bounded length. Returns the normalized URL.
fn validate_chat_link(url: &str) -> Result<tauri::Url, AppError> {
    let refuse = |reason: &str| AppError::invalid_input(format!("open_chat_link: {reason}"));
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_CHAT_LINK_BYTES {
        return Err(refuse("URL is empty or too long"));
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|_| refuse("invalid URL"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(refuse("only http and https links can be opened"));
    }
    if parsed.host_str().is_none_or(str::is_empty) {
        return Err(refuse("link has no host"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(refuse("links with embedded credentials are not opened"));
    }
    if parsed.as_str().len() > MAX_CHAT_LINK_BYTES {
        return Err(refuse("URL is empty or too long"));
    }
    Ok(parsed)
}

/// Open a link the user clicked in a chat message in the default browser.
#[tauri::command]
pub(crate) async fn open_chat_link(url: String, app: tauri::AppHandle) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;

    let parsed = validate_chat_link(&url)?;
    app.opener()
        .open_url(parsed, None::<&str>)
        .map_err(|e| AppError::platform(format!("open_chat_link: {e}")))
}

#[cfg(test)]
mod chat_link_tests {
    use super::validate_chat_link;

    #[test]
    fn accepts_only_plain_web_links() {
        for ok in [
            "https://example.com",
            "http://example.com/path?q=1#frag",
            "https://sub.example.co.uk:8443/a",
            "  https://example.com/trimmed  ",
        ] {
            assert!(validate_chat_link(ok).is_ok(), "{ok}");
        }
        let long = format!("https://example.com/{}", "a".repeat(2048));
        for bad in [
            "",
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "ms-settings:privacy",
            "landrop://open",
            "ftp://example.com/file",
            "https://user:pass@example.com",
            "https://user@example.com",
            "https://",
            "data:text/html,<script>alert(1)</script>",
            "not a url",
            long.as_str(),
        ] {
            assert!(validate_chat_link(bad).is_err(), "{bad}");
        }
        // The reasons are the texts the frontend has always been given.
        for (bad, reason) in [
            ("", "open_chat_link: URL is empty or too long"),
            ("not a url", "open_chat_link: invalid URL"),
            (
                "ftp://example.com/file",
                "open_chat_link: only http and https links can be opened",
            ),
            (
                "https://user:pass@example.com",
                "open_chat_link: links with embedded credentials are not opened",
            ),
        ] {
            assert_eq!(
                validate_chat_link(bad).unwrap_err().to_string(),
                reason,
                "{bad}"
            );
        }
    }
}
