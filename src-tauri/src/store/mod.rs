//! Files the app keeps for the frontend: the message history database, and
//! the two operations on the store plugin's `app-state.json` that the
//! frontend's migration and recovery need.

pub(crate) mod app_state;
mod aside;
pub(crate) mod history;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use serde::Serialize;
use serde_json::Value;
use serde_json::value::RawValue;

use crate::error::AppError;
use history::{HistoryDb, HistoryStats, ImportOutcome, Opened};

/// `history_load`: every message in order, whether the one-time import has
/// run, and where a damaged database was moved this session (else `null`).
#[derive(Serialize)]
pub(crate) struct HistoryLoad {
    messages: Vec<Box<RawValue>>,
    imported: bool,
    quarantined: Option<String>,
}

/// The one owner of the history database. Its connection is opened once, on
/// first use, and only ever touched under the lock on the blocking pool. An
/// open that failed is not retried: every call reports it for the rest of
/// the session, and nothing is created in place of the file.
#[derive(Clone)]
pub(crate) struct History {
    inner: Arc<Inner>,
}

struct Inner {
    path: PathBuf,
    /// `None` until the first call; then the open database or why it failed.
    state: Mutex<Option<Result<Opened, String>>>,
}

impl Inner {
    fn with_open<T>(
        &self,
        task: impl FnOnce(&mut Opened) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        match state.get_or_insert_with(|| self.open()) {
            Ok(opened) => task(opened),
            Err(message) => Err(AppError::storage(message.clone())),
        }
    }

    fn open(&self) -> Result<Opened, String> {
        HistoryDb::open(&self.path, unix_seconds()).map_err(|error| {
            tracing::error!(path = %self.path.display(), %error, "message history is unavailable");
            error.to_string()
        })
    }
}

impl History {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self {
            inner: Arc::new(Inner {
                path,
                state: Mutex::new(None),
            }),
        }
    }

    /// Open the database now, if no call has yet. Blocking: startup runs it
    /// on the blocking pool so the first load does not wait for it.
    pub(crate) fn open_now(&self) {
        let mut state = self
            .inner
            .state
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        state.get_or_insert_with(|| self.inner.open());
    }

    /// Delete the voice notes in `directory` that no stored message shows,
    /// made before `made_before` (`media::voice::sweep_unshown`). Only when
    /// the history is what it was: not when it failed to open, and not when
    /// a damaged database was ever moved aside, since the messages that one
    /// holds may still show them. Blocking; returns how many were deleted.
    pub(crate) fn sweep_voice_notes(&self, directory: &Path, made_before: SystemTime) -> usize {
        let state = self
            .inner
            .state
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let Some(Ok(opened)) = state.as_ref() else {
            return 0;
        };
        if opened.quarantined.is_some() || history::has_damaged_copy(&self.inner.path) {
            return 0;
        }
        crate::media::voice::sweep_unshown(directory, made_before, |name| {
            opened.db.mentions(name).unwrap_or(true)
        })
    }

    async fn run<T: Send + 'static>(
        &self,
        task: impl FnOnce(&mut Opened) -> Result<T, AppError> + Send + 'static,
    ) -> Result<T, AppError> {
        let inner = Arc::clone(&self.inner);
        tokio::task::spawn_blocking(move || inner.with_open(task)).await?
    }

    pub(crate) async fn load(&self) -> Result<HistoryLoad, AppError> {
        self.run(|opened| {
            Ok(HistoryLoad {
                messages: opened.db.load_all()?,
                imported: opened.db.is_imported()?,
                quarantined: opened
                    .quarantined
                    .as_ref()
                    .map(|path| path.to_string_lossy().into_owned()),
            })
        })
        .await
    }

    pub(crate) async fn apply(
        &self,
        upserts: Vec<Value>,
        deletes: Vec<String>,
    ) -> Result<(), AppError> {
        self.run(move |opened| opened.db.apply(&upserts, &deletes))
            .await
    }

    pub(crate) async fn import_legacy(
        &self,
        messages: Vec<Value>,
    ) -> Result<ImportOutcome, AppError> {
        self.run(move |opened| opened.db.import_legacy(&messages))
            .await
    }

    pub(crate) async fn stats(&self) -> Result<HistoryStats, AppError> {
        self.run(|opened| opened.db.stats()).await
    }

    pub(crate) async fn load_conversation(
        &self,
        peer_id: String,
        before: Option<String>,
        limit: u32,
    ) -> Result<Vec<Box<RawValue>>, AppError> {
        self.run(move |opened| {
            opened
                .db
                .load_conversation(&peer_id, before.as_deref(), limit)
        })
        .await
    }
}

/// Seconds since the Unix epoch, for the names of files moved aside.
pub(crate) fn unix_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

#[cfg(test)]
mod tests {
    use super::History;
    use super::history::HISTORY_FILE;
    use crate::error::AppError;
    use crate::test_support::created_test_directory;
    use serde_json::json;
    use std::path::{Path, PathBuf};
    use std::time::{Duration, SystemTime};

    fn message(id: &str) -> serde_json::Value {
        json!({
            "id": id,
            "peerId": "alice",
            "direction": "received",
            "text": "hi",
            "timestamp": "2026-12-08T10:00:00.000Z",
        })
    }

    #[tokio::test]
    async fn the_commands_return_the_frontend_contract() {
        let directory = created_test_directory("history-contract");
        let history = History::new(directory.join(HISTORY_FILE));
        history.open_now();

        history
            .apply(vec![message("m1"), message("m2")], Vec::new())
            .await
            .unwrap();
        history
            .apply(Vec::new(), vec!["m2".to_string()])
            .await
            .unwrap();
        assert_eq!(
            serde_json::to_value(history.load().await.unwrap()).unwrap(),
            json!({ "messages": [message("m1")], "imported": false, "quarantined": null })
        );

        let imported = history
            .import_legacy(vec![message("m1"), message("m3")])
            .await
            .unwrap();
        assert_eq!(
            serde_json::to_value(imported).unwrap(),
            json!({ "inserted": 1, "alreadyImported": false })
        );
        assert_eq!(
            serde_json::to_value(history.load().await.unwrap()).unwrap()["imported"],
            json!(true)
        );

        let stats = serde_json::to_value(history.stats().await.unwrap()).unwrap();
        assert_eq!(stats["count"], json!(2));
        assert!(stats["bytes"].as_u64().unwrap() > 0, "{stats}");

        let page = history
            .load_conversation("alice".to_string(), Some("m3".to_string()), 10)
            .await
            .unwrap();
        assert_eq!(serde_json::to_value(page).unwrap(), json!([message("m1")]));

        drop(history);
        std::fs::remove_dir_all(directory).unwrap();
    }

    fn voice_message(id: &str, path: &Path) -> serde_json::Value {
        json!({
            "id": id,
            "peerId": "alice",
            "direction": "sent",
            "text": "",
            "timestamp": "2026-12-08T10:00:00.000Z",
            "attachments": [
                { "name": "voice-note.m4a", "path": path.to_string_lossy(), "type": "audio" }
            ],
        })
    }

    /// A voice note recorded an hour ago, before this run of the app.
    fn earlier_voice_note(directory: &Path, name: &str) -> PathBuf {
        let path = directory.join(name);
        std::fs::write(&path, b"audio").unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(3600))
            .unwrap();
        path
    }

    #[tokio::test]
    async fn voice_notes_no_stored_message_shows_are_swept_only_from_a_sound_history() {
        let directory = created_test_directory("history-voice-sweep");
        let voice = directory.join("voice");
        std::fs::create_dir(&voice).unwrap();
        let shown = earlier_voice_note(&voice, "voice-note-20261201-101010-aaaaaaaa.m4a");
        let draft = earlier_voice_note(&voice, "voice-note-20261201-101011-bbbbbbbb.m4a");
        let history = History::new(directory.join(HISTORY_FILE));
        history.open_now();
        history
            .apply(vec![voice_message("m1", &shown)], Vec::new())
            .await
            .unwrap();

        // A damaged database moved aside, now or in an earlier run, may still show them.
        let damaged = directory.join(format!("{HISTORY_FILE}.corrupt-7"));
        std::fs::write(&damaged, b"not a database").unwrap();
        assert_eq!(history.sweep_voice_notes(&voice, SystemTime::now()), 0);
        assert!(draft.exists());

        std::fs::remove_file(&damaged).unwrap();
        assert_eq!(history.sweep_voice_notes(&voice, SystemTime::now()), 1);
        assert!(shown.exists(), "a stored message shows it");
        assert!(!draft.exists(), "no message shows it");

        drop(history);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_history_that_did_not_open_sweeps_nothing() {
        let directory = created_test_directory("history-voice-sweep-failed");
        let path = directory.join(HISTORY_FILE);
        {
            let conn = rusqlite::Connection::open(&path).unwrap();
            conn.pragma_update(None, "user_version", 99).unwrap();
        }
        let voice = directory.join("voice");
        std::fs::create_dir(&voice).unwrap();
        let note = earlier_voice_note(&voice, "voice-note-20261201-101010-aaaaaaaa.m4a");

        let history = History::new(path);
        assert_eq!(history.sweep_voice_notes(&voice, SystemTime::now()), 0);
        history.open_now();
        assert_eq!(history.sweep_voice_notes(&voice, SystemTime::now()), 0);
        assert!(note.exists());

        drop(history);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn a_corrupt_file_is_moved_aside_once_and_reported_on_every_load() {
        let directory = created_test_directory("history-owner-corrupt");
        let path = directory.join(HISTORY_FILE);
        std::fs::write(&path, b"not a database at all\n".repeat(100)).unwrap();
        let history = History::new(path);

        history
            .apply(vec![message("m1")], Vec::new())
            .await
            .unwrap();
        let first = serde_json::to_value(history.load().await.unwrap()).unwrap();
        let second = serde_json::to_value(history.load().await.unwrap()).unwrap();

        let aside = first["quarantined"].as_str().unwrap().to_string();
        assert!(aside.contains("history.sqlite3.corrupt-"), "{aside}");
        assert_eq!(
            std::fs::read(&aside).unwrap(),
            b"not a database at all\n".repeat(100)
        );
        assert_eq!(first["messages"], json!([message("m1")]));
        assert_eq!(second, first);
        let corrupt_files = std::fs::read_dir(&directory)
            .unwrap()
            .filter(|entry| {
                entry
                    .as_ref()
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .contains(".corrupt-")
            })
            .count();
        assert_eq!(corrupt_files, 1);

        drop(history);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn a_failed_open_is_reported_to_every_call_and_creates_nothing() {
        let directory = created_test_directory("history-owner-failed");
        let path = directory.join(HISTORY_FILE);
        {
            let conn = rusqlite::Connection::open(&path).unwrap();
            conn.pragma_update(None, "user_version", 99).unwrap();
        }
        let before = std::fs::read(&path).unwrap();
        let history = History::new(path.clone());
        history.open_now();

        for _ in 0..2 {
            let error = history.load().await.err().unwrap();
            assert!(matches!(error, AppError::Storage(_)), "{error:?}");
            assert!(
                error
                    .to_string()
                    .starts_with("Message history could not be opened: "),
                "{error}"
            );
        }
        let error = history
            .apply(vec![message("m1")], Vec::new())
            .await
            .unwrap_err();
        assert!(matches!(error, AppError::Storage(_)), "{error:?}");
        assert!(history.import_legacy(vec![message("m1")]).await.is_err());

        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 1);
        drop(history);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
