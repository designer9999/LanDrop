//! Windows Firewall helper for LAN and Tailscale reception.
//!
//! LanDrop installs per user, so the installer cannot add firewall rules, and
//! Windows' first-run prompt only allows private networks by default. Windows
//! often classifies the Tailscale adapter as a public network, which silently
//! blocks colleagues on the tailnet. This adds one narrow inbound rule, with the
//! user's explicit UAC approval: LanDrop's executable, TCP 29171 (and mDNS on the
//! LAN), only from the local subnet and the Tailscale range, on any profile.

use crate::error::AppError;

#[cfg(target_os = "windows")]
const TCP_RULE: &str = "LanDrop (LAN and Tailscale)";
#[cfg(target_os = "windows")]
const MDNS_RULE: &str = "LanDrop discovery (LAN)";

#[derive(serde::Serialize)]
pub(crate) struct FirewallStatus {
    /// The helper exists on this platform.
    supported: bool,
    /// LanDrop's LAN + Tailscale inbound rule is present.
    configured: bool,
}

#[cfg(target_os = "windows")]
fn rule_exists(name: &str) -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("netsh")
        .args([
            "advfirewall",
            "firewall",
            "show",
            "rule",
            &format!("name={name}"),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

/// The elevated command line: replace earlier copies, then add both rules.
#[cfg(any(target_os = "windows", test))]
fn rule_script(exe: &str) -> Result<String, AppError> {
    if exe.contains('"') || exe.contains('&') || exe.contains('%') || exe.is_empty() {
        return Err(AppError::unsupported(
            "Unexpected characters in the LanDrop install path",
        ));
    }
    let tcp = "LanDrop (LAN and Tailscale)";
    let mdns = "LanDrop discovery (LAN)";
    Ok(format!(
        "netsh advfirewall firewall delete rule name=\"{tcp}\" >nul 2>&1 & \
         netsh advfirewall firewall delete rule name=\"{mdns}\" >nul 2>&1 & \
         netsh advfirewall firewall add rule name=\"{tcp}\" dir=in action=allow \
         program=\"{exe}\" protocol=TCP localport=29171 \
         remoteip=LocalSubnet,100.64.0.0/10 profile=any enable=yes && \
         netsh advfirewall firewall add rule name=\"{mdns}\" dir=in action=allow \
         program=\"{exe}\" protocol=UDP localport=5353 remoteip=LocalSubnet \
         profile=any enable=yes"
    ))
}

/// Whether the helper exists here and LanDrop's rules are present.
pub(crate) async fn status() -> FirewallStatus {
    #[cfg(target_os = "windows")]
    {
        let configured =
            tokio::task::spawn_blocking(|| rule_exists(TCP_RULE) && rule_exists(MDNS_RULE))
                .await
                .unwrap_or(false);
        FirewallStatus {
            supported: true,
            configured,
        }
    }
    #[cfg(not(target_os = "windows"))]
    FirewallStatus {
        supported: false,
        configured: false,
    }
}

/// Ask Windows (UAC) to add LanDrop's inbound rules. Rejects with "cancelled"
/// when the user declines the prompt.
pub(crate) async fn allow_inbound() -> Result<(), AppError> {
    #[cfg(target_os = "windows")]
    {
        let exe = std::env::current_exe()
            .map_err(|e| AppError::io("Cannot locate LanDrop", e))?
            .to_string_lossy()
            .into_owned();
        let script = rule_script(&exe)?;
        tokio::task::spawn_blocking(move || run_elevated(&script)).await??;
        // `netsh` again: a child process, so not on an async worker.
        let added = tokio::task::spawn_blocking(|| rule_exists(TCP_RULE))
            .await
            .unwrap_or(false);
        if added {
            Ok(())
        } else {
            Err(AppError::platform("Windows did not add the firewall rule"))
        }
    }
    #[cfg(not(target_os = "windows"))]
    Err(AppError::unsupported(
        "The firewall helper is only available on Windows",
    ))
}

#[cfg(target_os = "windows")]
#[expect(
    unsafe_code,
    reason = "UAC elevation requires the ShellExecuteExW FFI call"
)]
fn run_elevated(script: &str) -> Result<(), AppError> {
    use windows::Win32::Foundation::{CloseHandle, ERROR_CANCELLED, WAIT_OBJECT_0};
    use windows::Win32::System::Threading::{GetExitCodeProcess, INFINITE, WaitForSingleObject};
    use windows::Win32::UI::Shell::{
        SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW,
    };
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;
    use windows::core::{HSTRING, PCWSTR, w};

    // /s keeps the inner quotes literal once the outer pair is stripped.
    let parameters = HSTRING::from(format!("/d /s /c \"{script}\""));
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: w!("runas"),
        lpFile: w!("cmd.exe"),
        lpParameters: PCWSTR(parameters.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    // SAFETY: `info` and the strings it points to outlive the call.
    if let Err(error) = unsafe { ShellExecuteExW(&mut info) } {
        return Err(if error.code() == ERROR_CANCELLED.to_hresult() {
            // The user declined the UAC prompt.
            AppError::Cancelled
        } else {
            AppError::platform(format!("Could not ask Windows for permission: {error}"))
        });
    }
    if info.hProcess.is_invalid() {
        return Err(AppError::platform(
            "Windows did not start the firewall change",
        ));
    }
    let mut code = 1u32;
    // SAFETY: hProcess is a valid process handle owned by us until CloseHandle.
    unsafe {
        let waited = WaitForSingleObject(info.hProcess, INFINITE);
        // Without an exit code, `code` keeps its failure value.
        crate::logging::debug_on_err(
            GetExitCodeProcess(info.hProcess, &mut code),
            "read the exit code of the firewall change",
        );
        crate::logging::debug_on_err(
            CloseHandle(info.hProcess),
            "close the handle of the firewall change",
        );
        if waited != WAIT_OBJECT_0 {
            return Err(AppError::platform("Waiting for the firewall change failed"));
        }
    }
    if code == 0 {
        Ok(())
    } else {
        Err(AppError::platform(format!(
            "netsh reported an error (exit code {code})"
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::rule_script;

    #[test]
    fn rule_is_narrow_and_quotes_the_install_path() {
        let script = rule_script(r"C:\Users\A User\AppData\Local\LanDrop\landrop.exe").unwrap();
        assert!(script.contains(r#"program="C:\Users\A User\AppData\Local\LanDrop\landrop.exe""#));
        assert!(script.contains("localport=29171 remoteip=LocalSubnet,100.64.0.0/10 profile=any"));
        assert!(script.contains("localport=5353 remoteip=LocalSubnet profile=any"));
        assert!(!script.contains("remoteip=any"));
    }

    #[test]
    fn rejects_paths_that_could_break_the_command_line() {
        assert!(rule_script(r#"C:\evil" & calc.exe"#).is_err());
        assert!(rule_script("C:\\a%PATH%\\landrop.exe").is_err());
        assert!(rule_script("").is_err());
    }
}
