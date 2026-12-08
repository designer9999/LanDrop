//! Windows integration: Explorer, the firewall helper, toast notifications.
//! The firewall module builds everywhere: elsewhere it reports that it is
//! not supported.

#[cfg(target_os = "windows")]
pub(crate) mod explorer;
pub(crate) mod firewall;
#[cfg(windows)]
pub(crate) mod toast;
