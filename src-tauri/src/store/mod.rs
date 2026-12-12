//! Files the app keeps for the frontend: the message history database.

pub(crate) mod history;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use serde::Serialize;
use serde_json::Value;
use serde_json::value::RawValue;

use crate::error::AppError;
use history::{HistoryDb, Opened};

/// `history_load`: every message in order, and whether a damaged database
/// was reset since the last load (reported once).
#[derive(Serialize)]
pub(crate) struct HistoryLoad {
    messages: Vec<Box<RawValue>>,
    reset: bool,
}

/// The one owner of the history database. Its connection is opened once, on
/// first use, and only ever touched under the lock on the blocking pool. An
/// open that failed is not retried: every call reports it for the rest of
/// the session.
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
        HistoryDb::open(&self.path).map_err(|error| {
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

    /// Delete private camera drafts and voice notes no stored message shows,
    /// made before `made_before` (`media::voice::sweep_unshown`). Not when
    /// the history failed to open. Blocking; returns how many were deleted.
    pub(crate) fn sweep_private_drafts(&self, directory: &Path, made_before: SystemTime) -> usize {
        let state = self
            .inner
            .state
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let Some(Ok(opened)) = state.as_ref() else {
            return 0;
        };
        let mentioned = |name: &str| opened.db.mentions(name).unwrap_or(true);
        let removed = crate::media::voice::sweep_unshown(directory, made_before, mentioned);
        #[cfg(target_os = "android")]
        let removed = removed
            + crate::media::store::sweep_camera_drafts(
                &directory.with_file_name("media_history"),
                made_before,
                mentioned,
            );
        removed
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
                reset: std::mem::take(&mut opened.reset),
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
            json!({ "messages": [message("m1")], "reset": false })
        );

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
    async fn voice_notes_no_stored_message_shows_are_swept() {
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

        assert_eq!(history.sweep_private_drafts(&voice, SystemTime::now()), 1);
        assert!(shown.exists(), "a stored message shows it");
        assert!(!draft.exists(), "no message shows it");

        drop(history);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_history_that_did_not_open_sweeps_nothing() {
        let directory = created_test_directory("history-voice-sweep-failed");
        // A directory where the database should be: it cannot be opened.
        let path = directory.join(HISTORY_FILE);
        std::fs::create_dir(&path).unwrap();
        let voice = directory.join("voice");
        std::fs::create_dir(&voice).unwrap();
        let note = earlier_voice_note(&voice, "voice-note-20261201-101010-aaaaaaaa.m4a");

        let history = History::new(path);
        assert_eq!(history.sweep_private_drafts(&voice, SystemTime::now()), 0);
        history.open_now();
        assert_eq!(history.sweep_private_drafts(&voice, SystemTime::now()), 0);
        assert!(note.exists());

        drop(history);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn a_damaged_file_is_reset_and_reported_once() {
        let directory = created_test_directory("history-owner-damaged");
        let path = directory.join(HISTORY_FILE);
        std::fs::write(&path, b"not a database at all\n".repeat(100)).unwrap();
        let history = History::new(path);

        history
            .apply(vec![message("m1")], Vec::new())
            .await
            .unwrap();
        let first = serde_json::to_value(history.load().await.unwrap()).unwrap();
        let second = serde_json::to_value(history.load().await.unwrap()).unwrap();

        assert_eq!(first, json!({ "messages": [message("m1")], "reset": true }));
        assert_eq!(
            second,
            json!({ "messages": [message("m1")], "reset": false })
        );
        // No copy of the damaged file is kept: only the database and SQLite's own files.
        for entry in std::fs::read_dir(&directory).unwrap() {
            let name = entry.unwrap().file_name().to_string_lossy().into_owned();
            assert!(
                [HISTORY_FILE, "history.sqlite3-wal", "history.sqlite3-shm"]
                    .contains(&name.as_str()),
                "{name}"
            );
        }

        drop(history);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn a_failed_open_is_reported_to_every_call_and_deletes_nothing() {
        let directory = created_test_directory("history-owner-failed");
        // A directory where the database should be: it cannot be opened.
        let path = directory.join(HISTORY_FILE);
        std::fs::create_dir(&path).unwrap();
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

        assert!(path.is_dir());
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 1);
        drop(history);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
