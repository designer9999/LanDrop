//! The operating system: paths, the shell, the clipboard, Windows
//! integration, and what this platform supports.

pub(crate) mod clipboard;
pub(crate) mod paths;
pub(crate) mod shell;
pub(crate) mod windows;

use serde::Serialize;

/// True when running inside a Wayland session (always false off Linux).
pub(crate) fn is_wayland_session() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::env::var("WAYLAND_DISPLAY").is_ok()
            || std::env::var("XDG_SESSION_TYPE").is_ok_and(|v| v == "wayland")
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// What this platform can do, so the UI can hide what would not work.
#[derive(Debug, Serialize)]
pub(crate) struct PlatformInfo {
    /// `std::env::consts::OS`: `windows`, `macos`, `linux`, `android`, …
    pub(crate) os: &'static str,
    pub(crate) is_wayland: bool,
    /// Wayland's security model blocks global hotkeys.
    pub(crate) supports_global_hotkeys: bool,
    /// Wayland compositors do not let an app place its own window.
    pub(crate) supports_window_state_persistence: bool,
}

impl PlatformInfo {
    fn for_session(is_wayland: bool) -> Self {
        Self {
            os: std::env::consts::OS,
            is_wayland,
            supports_global_hotkeys: !is_wayland,
            supports_window_state_persistence: !is_wayland,
        }
    }
}

/// What the platform this process runs on supports.
pub(crate) fn platform_info() -> PlatformInfo {
    PlatformInfo::for_session(is_wayland_session())
}

#[cfg(test)]
mod tests {
    use super::PlatformInfo;
    use serde_json::json;

    #[test]
    fn platform_info_keeps_its_json_shape() {
        assert_eq!(
            serde_json::to_value(PlatformInfo::for_session(false)).unwrap(),
            json!({
                "os": std::env::consts::OS,
                "is_wayland": false,
                "supports_global_hotkeys": true,
                "supports_window_state_persistence": true,
            })
        );
        // On Wayland neither global hotkeys nor window placement work.
        assert_eq!(
            serde_json::to_value(PlatformInfo::for_session(true)).unwrap(),
            json!({
                "os": std::env::consts::OS,
                "is_wayland": true,
                "supports_global_hotkeys": false,
                "supports_window_state_persistence": false,
            })
        );
    }
}
