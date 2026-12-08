use super::is_tailscale_ipv4;
use std::collections::{HashMap, HashSet};
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_REMEMBERED: usize = 32;
const FORGET_AFTER_SECS: u64 = 90 * 24 * 60 * 60;

#[derive(Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct Remembered {
    /// Tailscale IPv4 → last time a LanDrop identity answered there (unix s).
    peers: HashMap<Ipv4Addr, u64>,
}

impl Remembered {
    pub(crate) fn ips(&self) -> HashSet<Ipv4Addr> {
        self.peers.keys().copied().collect()
    }

    /// Returns true when the address was not known before.
    pub(crate) fn remember(&mut self, ip: Ipv4Addr, now: u64) -> bool {
        if !is_tailscale_ipv4(ip) {
            return false;
        }
        let new = self.peers.insert(ip, now).is_none();
        self.peers
            .retain(|_, seen| now.saturating_sub(*seen) <= FORGET_AFTER_SECS);
        while self.peers.len() > MAX_REMEMBERED {
            let Some(oldest) = self
                .peers
                .iter()
                .min_by_key(|(_, seen)| **seen)
                .map(|(ip, _)| *ip)
            else {
                break;
            };
            self.peers.remove(&oldest);
        }
        new
    }
}

struct Store {
    path: Option<PathBuf>,
    remembered: Remembered,
}

fn store() -> &'static Mutex<Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    STORE.get_or_init(|| {
        Mutex::new(Store {
            path: None,
            remembered: Remembered::default(),
        })
    })
}

pub(crate) fn wakeup() -> &'static tokio::sync::Notify {
    static WAKE: OnceLock<tokio::sync::Notify> = OnceLock::new();
    WAKE.get_or_init(tokio::sync::Notify::new)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

/// Load remembered peers from the app data directory (once per launch).
pub(crate) fn init(data_dir: &std::path::Path) {
    let path = data_dir.join("tailnet_peers.json");
    let remembered = std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    if let Ok(mut store) = store().lock() {
        store.path = Some(path);
        store.remembered = remembered;
    }
}

/// Record a tailnet address that reached or answered this device. New
/// addresses wake discovery so the reciprocal identity check runs promptly.
pub(crate) fn remember(ip: Ipv4Addr) {
    let Ok(mut store) = store().lock() else {
        return;
    };
    let new = store.remembered.remember(ip, now());
    if let (Some(path), Ok(json)) = (&store.path, serde_json::to_vec(&store.remembered)) {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the list is rewritten in full at the next change"
        )]
        let _ = crate::platform::paths::write_atomic(path, &json);
    }
    drop(store);
    if new {
        wakeup().notify_one();
    }
}

pub(crate) fn candidates() -> HashSet<Ipv4Addr> {
    store()
        .lock()
        .map(|store| store.remembered.ips())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembered_tailnet_peers_are_bounded_and_expire() {
        let mut remembered = Remembered::default();
        assert!(remembered.remember(Ipv4Addr::new(100, 64, 0, 1), 1_000));
        assert!(!remembered.remember(Ipv4Addr::new(100, 64, 0, 1), 2_000));
        assert!(!remembered.remember(Ipv4Addr::new(192, 168, 0, 1), 2_000));
        for i in 0..40u8 {
            remembered.remember(Ipv4Addr::new(100, 65, 0, i), 3_000 + u64::from(i));
        }
        assert_eq!(remembered.ips().len(), 32);
        // Ninety days later everything not seen since is forgotten.
        remembered.remember(Ipv4Addr::new(100, 66, 0, 1), 3_000 + 91 * 24 * 60 * 60);
        assert_eq!(
            remembered.ips(),
            HashSet::from([Ipv4Addr::new(100, 66, 0, 1)])
        );
    }
}
