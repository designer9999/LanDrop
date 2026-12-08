//! Process-wide diagnostic logging.
//!
//! Events go through `tracing` to stderr, which is where the `eprintln!` calls
//! they replace wrote. What the user sees in the app's log panel is separate:
//! that is the `lan_log` event (`events::lan_log`), which also logs here.

use std::fmt::Display;

/// Install the stderr subscriber. Called once, first thing in `run`.
pub(crate) fn init() {
    let max_level = if cfg!(debug_assertions) {
        tracing::Level::DEBUG
    } else {
        tracing::Level::INFO
    };
    let installed = tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_max_level(max_level)
        .try_init();
    if let Err(error) = installed {
        // Another subscriber is already installed; its output is as good.
        tracing::debug!(%error, "logging was already initialised");
    }
}

/// Log, as a warning, the failure of a step whose result does not change what
/// happens next but that someone diagnosing a problem will want to know about
/// (a setting that was not saved, an acknowledgement that was not sent).
pub(crate) fn warn_on_err<T, E: Display>(result: Result<T, E>, action: &'static str) {
    if let Err(error) = result {
        tracing::warn!(%error, action, "step failed; continuing");
    }
}

/// Log, at debug level, the failure of a best-effort step that is routinely
/// allowed to fail (removing a file that may be gone, focusing a window).
pub(crate) fn debug_on_err<T, E: Display>(result: Result<T, E>, action: &'static str) {
    if let Err(error) = result {
        tracing::debug!(%error, action, "best-effort step failed");
    }
}
