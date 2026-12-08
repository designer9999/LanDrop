//! Windows Explorer: reveal a path, and read the foreground window's
//! selection through COM.

use std::path::Path;

use crate::error::AppError;

/// Select a file in Explorer, or open a folder.
pub(crate) fn reveal(target: &Path) -> Result<(), AppError> {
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
    Ok(())
}

/// Get currently selected files from the active Windows Explorer window via native COM.
/// Uses IShellWindows → IWebBrowser2 → IShellBrowser → IFolderView2 → IShellItemArray.
pub(crate) async fn selection() -> Result<Vec<String>, AppError> {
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

fn com_error(error: windows::core::Error) -> AppError {
    AppError::platform(error.to_string())
}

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
