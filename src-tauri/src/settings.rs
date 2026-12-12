//! Where received files go: one value, one lock, saved on every change.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::Mutex;

use crate::error::AppError;
use crate::identity::normalize_uuid;

const SETTINGS_FILE: &str = "receive_folders.json";

/// The receive settings, as held in memory and as stored in
/// `receive_folders.json` in the app data directory.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ReceiveSettings {
    /// Folder for peers without their own. Empty: the platform default.
    pub(crate) default_out_folder: String,
    /// Per-peer folders, keyed by device UUID.
    pub(crate) peer_folders: HashMap<String, String>,
    /// Put received files into a `dd.mm.yyyy` subfolder.
    pub(crate) sort_by_date: bool,
}

/// Where one peer's files are written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ReceiveDestination {
    /// Empty: the platform default folder.
    pub(crate) folder: String,
    pub(crate) sort_by_date: bool,
}

impl ReceiveSettings {
    /// The peer's own folder, else the default folder, else the platform
    /// default (empty).
    pub(crate) fn destination_for(&self, peer_id: &str) -> ReceiveDestination {
        let folder = match self.peer_folders.get(peer_id) {
            Some(folder) if !folder.is_empty() => folder.clone(),
            _ => self.default_out_folder.clone(),
        };
        ReceiveDestination {
            folder,
            sort_by_date: self.sort_by_date,
        }
    }

    /// Set a peer's folder; an empty folder removes the override. The key is
    /// the canonical UUID, so an id in another spelling finds the same entry.
    pub(crate) fn set_peer_folder(&mut self, peer_id: &str, folder: &str) {
        let normalized = normalize_uuid(peer_id).unwrap_or_else(|| peer_id.trim().to_string());
        if folder.is_empty() {
            self.peer_folders.remove(peer_id);
            self.peer_folders.remove(&normalized);
        } else {
            self.peer_folders.insert(normalized, folder.to_string());
        }
    }

    /// The settings stored in `data_dir`; defaults when there is no usable
    /// file. Blocking file I/O: call it at startup.
    pub(crate) fn load(data_dir: &Path) -> Self {
        std::fs::read_to_string(data_dir.join(SETTINGS_FILE))
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default()
    }

    /// Replace the stored settings. A crash leaves the old file or the new
    /// one, never a torn mix.
    fn save(&self, path: &Path) -> Result<(), AppError> {
        if let Some(directory) = path.parent() {
            std::fs::create_dir_all(directory)
                .map_err(|e| AppError::io("Failed to create the app data directory", e))?;
        }
        let json = serde_json::to_string_pretty(self)
            .map_err(|e| AppError::internal(format!("Failed to encode receive settings: {e}")))?;
        crate::platform::paths::write_atomic(path, json.as_bytes())
            .map_err(|e| AppError::io("Failed to save receive folder settings", e))
    }
}

/// The process's receive settings. Cloning shares the same value.
#[derive(Clone)]
pub(crate) struct ReceiveSettingsStore {
    path: PathBuf,
    current: Arc<Mutex<ReceiveSettings>>,
}

impl ReceiveSettingsStore {
    /// Share `settings`; every later change is saved in `data_dir`.
    pub(crate) fn new(data_dir: &Path, settings: ReceiveSettings) -> Self {
        Self {
            path: data_dir.join(SETTINGS_FILE),
            current: Arc::new(Mutex::new(settings)),
        }
    }

    pub(crate) async fn snapshot(&self) -> ReceiveSettings {
        self.current.lock().await.clone()
    }

    pub(crate) async fn destination_for(&self, peer_id: &str) -> ReceiveDestination {
        self.current.lock().await.destination_for(peer_id)
    }

    /// The write owns the lock even if its caller goes away. Publish the new
    /// destination only after persistence succeeds, so the UI can retry safely.
    pub(crate) async fn update(
        &self,
        change: impl FnOnce(&mut ReceiveSettings),
    ) -> Result<(), AppError> {
        let mut current = Arc::clone(&self.current).lock_owned().await;
        let mut next = current.clone();
        change(&mut next);
        let path = self.path.clone();
        tokio::task::spawn_blocking(move || {
            next.save(&path)?;
            *current = next;
            Ok(())
        })
        .await?
    }
}

#[cfg(test)]
mod tests {
    use super::{ReceiveDestination, ReceiveSettings, ReceiveSettingsStore, SETTINGS_FILE};
    use std::collections::HashMap;
    use std::path::PathBuf;

    const PEER: &str = "550e8400-e29b-41d4-a716-446655440000";

    fn test_directory(label: &str) -> PathBuf {
        let directory =
            std::env::temp_dir().join(format!("landrop-settings-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&directory).expect("create temp dir");
        directory
    }

    #[test]
    fn folder_settings_round_trip() {
        let temp_dir = test_directory("round-trip");
        let path = temp_dir.join(SETTINGS_FILE);

        let mut peer_folders = HashMap::new();
        peer_folders.insert("peer-a".to_string(), "C:\\Transfers\\PeerA".to_string());
        peer_folders.insert("peer-b".to_string(), "D:\\Inbox\\PeerB".to_string());

        let settings = ReceiveSettings {
            default_out_folder: "C:\\Transfers".into(),
            peer_folders: peer_folders.clone(),
            sort_by_date: true,
        };
        settings.save(&path).expect("save settings");
        let loaded = ReceiveSettings::load(&temp_dir);

        assert_eq!(loaded.default_out_folder, "C:\\Transfers");
        assert_eq!(loaded.peer_folders, peer_folders);
        assert!(loaded.sort_by_date);
        // The file keeps the field names earlier versions wrote.
        let stored: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(
            stored,
            serde_json::json!({
                "default_out_folder": "C:\\Transfers",
                "peer_folders": {
                    "peer-a": "C:\\Transfers\\PeerA",
                    "peer-b": "D:\\Inbox\\PeerB",
                },
                "sort_by_date": true,
            })
        );

        std::fs::remove_dir_all(temp_dir).unwrap();
    }

    #[test]
    fn a_missing_or_unreadable_settings_file_means_defaults() {
        let directory = test_directory("defaults");
        assert_eq!(
            ReceiveSettings::load(&directory),
            ReceiveSettings::default()
        );
        std::fs::write(directory.join(SETTINGS_FILE), b"{ not json").unwrap();
        assert_eq!(
            ReceiveSettings::load(&directory),
            ReceiveSettings::default()
        );
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_peer_folder_wins_over_the_default_and_an_empty_one_does_not() {
        let mut settings = ReceiveSettings::default();
        let destination = |settings: &ReceiveSettings, peer: &str| settings.destination_for(peer);
        // Nothing configured: the platform default, written as an empty folder.
        assert_eq!(
            destination(&settings, PEER),
            ReceiveDestination {
                folder: String::new(),
                sort_by_date: false,
            }
        );

        settings.default_out_folder = "D:\\Inbox".into();
        settings.sort_by_date = true;
        assert_eq!(
            destination(&settings, PEER),
            ReceiveDestination {
                folder: "D:\\Inbox".into(),
                sort_by_date: true,
            }
        );

        settings.set_peer_folder(PEER, "E:\\FromColleague");
        assert_eq!(destination(&settings, PEER).folder, "E:\\FromColleague");
        assert_eq!(destination(&settings, "another-peer").folder, "D:\\Inbox");

        // An empty stored override (older files may hold one) falls through.
        settings.peer_folders.insert(PEER.into(), String::new());
        assert_eq!(destination(&settings, PEER).folder, "D:\\Inbox");
    }

    #[test]
    fn peer_folders_are_keyed_by_the_canonical_id_and_cleared_by_an_empty_folder() {
        let mut settings = ReceiveSettings::default();
        settings.set_peer_folder(&format!("  {}  ", PEER.to_uppercase()), "E:\\FromColleague");
        assert_eq!(
            settings.peer_folders,
            HashMap::from([(PEER.to_string(), "E:\\FromColleague".to_string())])
        );

        // An id that is not a UUID is kept as typed, trimmed.
        settings.set_peer_folder(" legacy-peer ", "E:\\Legacy");
        assert_eq!(
            settings.peer_folders.get("legacy-peer").map(String::as_str),
            Some("E:\\Legacy")
        );

        // Clearing removes the canonical entry and one stored under the raw id.
        let raw = PEER.to_uppercase();
        settings.peer_folders.insert(raw.clone(), "E:\\Old".into());
        settings.set_peer_folder(&raw, "");
        assert!(!settings.peer_folders.contains_key(PEER));
        assert!(!settings.peer_folders.contains_key(&raw));
        assert!(settings.peer_folders.contains_key("legacy-peer"));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn failed_write_keeps_the_previous_receive_destination() {
        let directory = test_directory("unsaved");
        // A file where the data directory should be forces a portable I/O error.
        let file = directory.join("file");
        std::fs::write(&file, b"").unwrap();
        let store = ReceiveSettingsStore::new(&file, ReceiveSettings::default());
        let result = store
            .update(|settings| settings.default_out_folder = "new".into())
            .await;
        assert!(result.is_err());
        assert_eq!(store.snapshot().await, ReceiveSettings::default());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn every_change_is_saved_and_the_file_always_holds_the_latest_combination() {
        let directory = test_directory("store");
        let store = ReceiveSettingsStore::new(&directory, ReceiveSettings::load(&directory));
        assert_eq!(store.snapshot().await, ReceiveSettings::default());

        store
            .update(|settings| settings.default_out_folder = "D:\\Inbox".into())
            .await
            .unwrap();
        assert_eq!(ReceiveSettings::load(&directory), store.snapshot().await);
        assert_eq!(store.destination_for(PEER).await.folder, "D:\\Inbox");

        // Many changes at once, each to a different part of the settings. Each
        // saves a snapshot; were the saves not serialised, an earlier snapshot
        // could reach the disk last and drop the other changes.
        let changes = (0..24).map(|index| {
            let store = store.clone();
            tokio::spawn(async move {
                store
                    .update(|settings| match index % 3 {
                        0 => settings.sort_by_date = true,
                        1 => settings.default_out_folder = format!("D:\\Inbox{index}"),
                        _ => settings.set_peer_folder(&format!("peer-{index}"), "E:\\Peer"),
                    })
                    .await
                    .unwrap();
            })
        });
        for change in changes.collect::<Vec<_>>() {
            change.await.unwrap();
        }
        let current = store.snapshot().await;
        assert!(current.sort_by_date);
        assert_eq!(current.peer_folders.len(), 8);
        assert_eq!(
            ReceiveSettings::load(&directory),
            current,
            "the file holds exactly what is in memory"
        );
        let leftovers = std::fs::read_dir(&directory).unwrap().count();
        assert_eq!(leftovers, 1, "no staging file remains");

        std::fs::remove_dir_all(directory).unwrap();
    }
}
