//! The message history: one SQLite database, `history.sqlite3` in the app
//! data directory.
//!
//! Every message is one row of `messages`. `body` is the frontend's
//! `MessageEntry` exactly as it was sent; `id`, `peer_id` and `ts` are copied
//! out of it for lookups and order. `seq` numbers rows in the order they were
//! stored, so messages with equal timestamps keep their order; a replaced
//! message keeps its `seq`, and so its place. `meta` holds the next `seq`.
//!
//! Synchronous on purpose: the owner in `store` holds the one connection and
//! runs every call on the blocking pool.

use std::ffi::OsString;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, ErrorCode, TransactionBehavior, params};
use serde_json::value::RawValue;
use serde_json::{Map, Value};

use crate::error::AppError;

/// The database's file name in the app data directory.
pub(crate) const HISTORY_FILE: &str = "history.sqlite3";

/// Files SQLite keeps beside a database. Closing the connection normally
/// checkpoints a write-ahead log into the database and removes it; one that
/// is still there belongs to the damaged file and is deleted with it, since
/// left behind it would be replayed into the new database.
const SIDECARS: &[&str] = &["-wal", "-shm", "-journal"];

/// Bounds on one message. Ids on the wire are at most 128 bytes and
/// timestamps are ISO strings; a body holds at most 1 MiB of text plus the
/// sanitiser's capped attachment and path lists.
const MAX_ID_BYTES: usize = 256;
const MAX_TIMESTAMP_BYTES: usize = 64;
const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;

/// How long a statement waits for another connection's lock (a second
/// LanDrop process on the same data directory) before it fails.
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

const META_NEXT_SEQ: &str = "next_seq";

/// The schema ladder: entry `n` takes `user_version` from `n` to `n + 1`.
/// A released entry is never edited; a change is a new entry.
const MIGRATIONS: &[&str] = &[
    // 1: messages and meta.
    "CREATE TABLE messages (
         id TEXT PRIMARY KEY,
         peer_id TEXT NOT NULL,
         ts TEXT NOT NULL,
         seq INTEGER NOT NULL,
         body TEXT NOT NULL
     );
     CREATE INDEX messages_peer_ts_seq ON messages (peer_id, ts, seq);
     CREATE TABLE meta (
         key TEXT PRIMARY KEY,
         value TEXT NOT NULL
     );",
];

const UPSERT: &str = "INSERT INTO messages (id, peer_id, ts, seq, body)
     VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (id) DO UPDATE
     SET peer_id = excluded.peer_id, ts = excluded.ts, body = excluded.body";

/// The open history database.
pub(crate) struct HistoryDb {
    conn: Connection,
}

/// A database that opened, and whether a damaged one was reset first and
/// the user is still to be told.
pub(crate) struct Opened {
    pub(crate) db: HistoryDb,
    pub(crate) reset: bool,
}

/// Why a database did not open.
enum OpenError {
    /// The file is not a database, fails SQLite's quick check, or was written
    /// by a newer schema. It is deleted and a new history started.
    Damaged(String),
    /// Anything else (locked, not permitted). The file is left exactly as it is.
    Failed(String),
}

impl From<rusqlite::Error> for OpenError {
    fn from(error: rusqlite::Error) -> Self {
        match error.sqlite_error_code() {
            Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt) => {
                Self::Damaged(error.to_string())
            }
            _ => Self::Failed(error.to_string()),
        }
    }
}

impl OpenError {
    fn reason(self) -> String {
        match self {
            Self::Damaged(reason) | Self::Failed(reason) => reason,
        }
    }
}

fn open_failed(reason: impl std::fmt::Display) -> AppError {
    AppError::storage(format!("Message history could not be opened: {reason}"))
}

fn read_failed(error: rusqlite::Error) -> AppError {
    AppError::storage(format!("Message history could not be read: {error}"))
}

fn write_failed(error: rusqlite::Error) -> AppError {
    AppError::storage(format!("Message history could not be saved: {error}"))
}

/// Delete the database at `path` and its sidecars; one that is not there is
/// fine. The sidecars go first, so a failure leaves the damaged file to be
/// found again at the next start rather than a new one beside an old log.
fn delete_with_sidecars(path: &Path) -> std::io::Result<()> {
    let sidecars = SIDECARS.iter().map(|suffix| {
        let mut joined = OsString::from(path.as_os_str());
        joined.push(suffix);
        PathBuf::from(joined)
    });
    for file in sidecars.chain(std::iter::once(path.to_path_buf())) {
        match std::fs::remove_file(&file) {
            Err(error) if error.kind() != ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }
    Ok(())
}

impl HistoryDb {
    /// Open the database at `path`, creating it when there is none. A file
    /// that is not a database, fails SQLite's quick check or was written by a
    /// newer schema is deleted with its sidecars, and a new, empty history is
    /// started. Any other failure (a locked or unreadable file) leaves the
    /// file as it is and opens nothing.
    pub(crate) fn open(path: &Path) -> Result<Opened, AppError> {
        let damage = match Self::open_file(path) {
            Ok(db) => return Ok(Opened { db, reset: false }),
            Err(OpenError::Failed(reason)) => return Err(open_failed(reason)),
            Err(OpenError::Damaged(reason)) => reason,
        };
        tracing::warn!(path = %path.display(), %damage, "message history is damaged; resetting it");
        delete_with_sidecars(path).map_err(|error| {
            open_failed(format!(
                "it is damaged ({damage}) and could not be deleted: {error}"
            ))
        })?;
        let db = Self::open_file(path).map_err(|error| open_failed(error.reason()))?;
        Ok(Opened { db, reset: true })
    }

    #[cfg(test)]
    fn open_in_memory() -> Result<Self, AppError> {
        let conn = Connection::open_in_memory().map_err(open_failed)?;
        Self::prepare(conn).map_err(|error| open_failed(error.reason()))
    }

    fn open_file(path: &Path) -> Result<Self, OpenError> {
        Self::prepare(Connection::open(path)?)
    }

    /// Check, configure and migrate a new connection. Nothing is written
    /// until the file is known to be a sound database this version can read.
    fn prepare(conn: Connection) -> Result<Self, OpenError> {
        conn.busy_timeout(BUSY_TIMEOUT)?;
        let version = user_version(&conn)?;
        if !usize::try_from(version).is_ok_and(|version| version <= MIGRATIONS.len()) {
            return Err(OpenError::Damaged(format!(
                "it was written by a newer version of LanDrop (schema {version}, \
                 this version reads up to {})",
                MIGRATIONS.len()
            )));
        }
        let check: String = conn.pragma_query_value(None, "quick_check", |row| row.get(0))?;
        if check != "ok" {
            return Err(OpenError::Damaged(check));
        }
        conn.pragma_update_and_check(None, "journal_mode", "WAL", |row| row.get::<_, String>(0))?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        let mut db = Self { conn };
        db.migrate()?;
        Ok(db)
    }

    /// Climb the ladder one step per transaction. The version is read again
    /// inside each, so two processes opening at once migrate only once.
    fn migrate(&mut self) -> Result<(), OpenError> {
        loop {
            let tx = self
                .conn
                .transaction_with_behavior(TransactionBehavior::Immediate)?;
            let version = user_version(&tx)?;
            let step = usize::try_from(version)
                .ok()
                .and_then(|version| MIGRATIONS.get(version));
            let Some(step) = step else {
                return Ok(());
            };
            tx.execute_batch(step)?;
            tx.pragma_update(None, "user_version", version + 1)?;
            tx.commit()?;
        }
    }

    /// Every message, oldest first: by timestamp, then in the order stored.
    pub(crate) fn load_all(&self) -> Result<Vec<Box<RawValue>>, AppError> {
        let mut statement = self
            .conn
            .prepare("SELECT id, body FROM messages ORDER BY ts, seq")
            .map_err(read_failed)?;
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(read_failed)?;
        let mut bodies = collect_bodies(rows)?;
        bodies.shrink_to_fit();
        Ok(bodies)
    }

    /// Store one change in one transaction: `deletes` are removed, then
    /// `upserts` are stored, replacing a stored message with the same id. An
    /// id in both lists is therefore kept. Every upsert is checked first; one
    /// malformed message rejects the whole change.
    pub(crate) fn apply(&mut self, upserts: &[Value], deletes: &[String]) -> Result<(), AppError> {
        let rows = validate(upserts)?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        if !deletes.is_empty() {
            let mut delete = tx
                .prepare("DELETE FROM messages WHERE id = ?1")
                .map_err(write_failed)?;
            for id in deletes {
                delete.execute([id]).map_err(write_failed)?;
            }
        }
        store_rows(&tx, &rows).map_err(write_failed)?;
        tx.commit().map_err(write_failed)
    }

    /// Whether any stored message contains `text` as it is written, such as
    /// the name of a file one of them shows.
    pub(crate) fn mentions(&self, text: &str) -> Result<bool, AppError> {
        self.conn
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM messages WHERE instr(body, ?1) > 0)",
                [text],
                |row| row.get(0),
            )
            .map_err(read_failed)
    }
}

fn user_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
}

/// Upsert every row, a new one with the next free `seq` number.
fn store_rows(conn: &Connection, rows: &[Row<'_>]) -> rusqlite::Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let mut seq: i64 = conn.query_row(
        "SELECT COALESCE(
             (SELECT CAST(value AS INTEGER) FROM meta WHERE key = ?1),
             (SELECT COALESCE(MAX(seq), 0) + 1 FROM messages)
         )",
        [META_NEXT_SEQ],
        |row| row.get(0),
    )?;
    let mut statement = conn.prepare(UPSERT)?;
    for row in rows {
        statement.execute(params![row.id, row.peer_id, row.ts, seq, row.body])?;
        seq += 1;
    }
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params![META_NEXT_SEQ, seq],
    )?;
    Ok(())
}

/// Rows of `(id, body)` as raw JSON. A stored body that is not JSON (the file
/// was edited by hand) is logged and left out rather than failing the load.
fn collect_bodies(
    rows: impl Iterator<Item = rusqlite::Result<(String, String)>>,
) -> Result<Vec<Box<RawValue>>, AppError> {
    let mut bodies = Vec::new();
    for row in rows {
        let (id, body) = row.map_err(read_failed)?;
        match RawValue::from_string(body) {
            Ok(raw) => bodies.push(raw),
            Err(error) => {
                tracing::warn!(%id, %error, "skipping a stored message that is not JSON");
            }
        }
    }
    Ok(bodies)
}

/// One checked message, ready to store.
struct Row<'a> {
    id: &'a str,
    peer_id: &'a str,
    ts: &'a str,
    body: String,
}

/// Check every message: an object with non-empty string `id`, `peerId` and
/// `timestamp` within their bounds, and a body within [`MAX_BODY_BYTES`].
fn validate(messages: &[Value]) -> Result<Vec<Row<'_>>, AppError> {
    messages
        .iter()
        .enumerate()
        .map(|(index, message)| {
            let invalid = |what: String| {
                AppError::invalid_input(format!("History message at index {index}: {what}"))
            };
            let object = message
                .as_object()
                .ok_or_else(|| invalid("not a JSON object".to_string()))?;
            let id = text_field(object, "id", MAX_ID_BYTES).map_err(invalid)?;
            let peer_id = text_field(object, "peerId", MAX_ID_BYTES).map_err(invalid)?;
            let ts = text_field(object, "timestamp", MAX_TIMESTAMP_BYTES).map_err(invalid)?;
            let body = serde_json::to_string(message)
                .map_err(|error| invalid(format!("cannot be stored ({error})")))?;
            if body.len() > MAX_BODY_BYTES {
                return Err(invalid(format!("larger than {MAX_BODY_BYTES} bytes")));
            }
            Ok(Row {
                id,
                peer_id,
                ts,
                body,
            })
        })
        .collect()
}

fn text_field<'a>(
    object: &'a Map<String, Value>,
    name: &str,
    max: usize,
) -> Result<&'a str, String> {
    let text = object
        .get(name)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .ok_or_else(|| format!("\"{name}\" must be a non-empty string"))?;
    if text.len() > max {
        return Err(format!("\"{name}\" is longer than {max} bytes"));
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::{HISTORY_FILE, HistoryDb, MAX_BODY_BYTES, MIGRATIONS};
    use crate::error::AppError;
    use crate::test_support::created_test_directory;
    use serde_json::value::RawValue;
    use serde_json::{Value, json};

    const T1: &str = "2026-12-08T10:00:01.000Z";
    const T2: &str = "2026-12-08T10:00:02.000Z";
    const T3: &str = "2026-12-08T10:00:03.000Z";

    fn message(id: &str, peer_id: &str, timestamp: &str) -> Value {
        json!({
            "id": id,
            "peerId": peer_id,
            "direction": "sent",
            "text": format!("text of {id}"),
            "timestamp": timestamp,
        })
    }

    fn parsed(raw: &RawValue) -> Value {
        serde_json::from_str(raw.get()).unwrap()
    }

    fn ids(bodies: &[Box<RawValue>]) -> Vec<String> {
        bodies
            .iter()
            .map(|raw| parsed(raw)["id"].as_str().unwrap().to_string())
            .collect()
    }

    fn memory() -> HistoryDb {
        HistoryDb::open_in_memory().unwrap()
    }

    fn pragma(db: &HistoryDb, name: &str) -> String {
        db.conn
            .pragma_query_value(None, name, |row| row.get::<_, rusqlite::types::Value>(0))
            .map(|value| match value {
                rusqlite::types::Value::Integer(number) => number.to_string(),
                rusqlite::types::Value::Text(text) => text,
                other => format!("{other:?}"),
            })
            .unwrap()
    }

    fn files_in(directory: &std::path::Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_message_round_trips_exactly_as_sent() {
        let mut db = memory();
        let sent = json!({
            "id": "m1",
            "peerId": "alice",
            "direction": "received",
            "text": "hi \u{1F600} \"quoted\" \\ back\nslash",
            "timestamp": T1,
            "attachments": [{ "name": "a.png", "path": "C:\\in\\a.png", "type": "image" }],
            "reactions": { "mine": "\u{1F44D}" },
            "status": "delivered",
        });
        db.apply(std::slice::from_ref(&sent), &[]).unwrap();

        let loaded = db.load_all().unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(parsed(&loaded[0]), sent);
    }

    #[test]
    fn load_orders_by_timestamp_then_by_arrival() {
        let mut db = memory();
        db.apply(
            &[
                message("late", "alice", T3),
                message("b1", "bob", T2),
                message("a1", "alice", T1),
            ],
            &[],
        )
        .unwrap();
        db.apply(&[message("b2", "bob", T2), message("a2", "alice", T2)], &[])
            .unwrap();

        assert_eq!(
            ids(&db.load_all().unwrap()),
            ["a1", "b1", "b2", "a2", "late"]
        );
    }

    #[test]
    fn an_upsert_replaces_the_message_and_keeps_its_place() {
        let mut db = memory();
        db.apply(
            &[
                message("m1", "alice", T1),
                message("m2", "alice", T1),
                message("m3", "alice", T1),
            ],
            &[],
        )
        .unwrap();
        let mut edited = message("m1", "alice", T1);
        edited["text"] = json!("edited");
        edited["status"] = json!("failed");

        db.apply(std::slice::from_ref(&edited), &[]).unwrap();

        let loaded = db.load_all().unwrap();
        assert_eq!(ids(&loaded), ["m1", "m2", "m3"]);
        assert_eq!(parsed(&loaded[0]), edited);
    }

    #[test]
    fn deletes_remove_messages_and_ignore_unknown_ids() {
        let mut db = memory();
        db.apply(
            &[message("m1", "alice", T1), message("m2", "alice", T2)],
            &[],
        )
        .unwrap();

        db.apply(&[], &["m1".to_string(), "never-stored".to_string()])
            .unwrap();

        assert_eq!(ids(&db.load_all().unwrap()), ["m2"]);
    }

    #[test]
    fn an_id_both_upserted_and_deleted_in_one_change_is_kept() {
        let mut db = memory();
        db.apply(
            &[message("m1", "alice", T1), message("m2", "alice", T2)],
            &[],
        )
        .unwrap();
        let mut replaced = message("m2", "alice", T2);
        replaced["text"] = json!("replaced");

        db.apply(
            &[replaced.clone(), message("m3", "bob", T3)],
            &["m1".to_string(), "m2".to_string()],
        )
        .unwrap();

        let loaded = db.load_all().unwrap();
        assert_eq!(ids(&loaded), ["m2", "m3"]);
        assert_eq!(parsed(&loaded[0]), replaced);
    }

    #[test]
    fn malformed_messages_are_rejected_and_nothing_is_written() {
        let mut db = memory();
        db.apply(&[message("kept", "alice", T1)], &[]).unwrap();
        let long_id = "x".repeat(257);
        let long_timestamp = "2".repeat(65);
        let cases = [
            (
                json!("just text"),
                "History message at index 1: not a JSON object",
            ),
            (
                json!({ "peerId": "alice", "timestamp": T1 }),
                "History message at index 1: \"id\" must be a non-empty string",
            ),
            (
                json!({ "id": 7, "peerId": "alice", "timestamp": T1 }),
                "History message at index 1: \"id\" must be a non-empty string",
            ),
            (
                json!({ "id": "", "peerId": "alice", "timestamp": T1 }),
                "History message at index 1: \"id\" must be a non-empty string",
            ),
            (
                json!({ "id": "m", "peerId": null, "timestamp": T1 }),
                "History message at index 1: \"peerId\" must be a non-empty string",
            ),
            (
                json!({ "id": "m", "peerId": "alice" }),
                "History message at index 1: \"timestamp\" must be a non-empty string",
            ),
            (
                json!({ "id": long_id, "peerId": "alice", "timestamp": T1 }),
                "History message at index 1: \"id\" is longer than 256 bytes",
            ),
            (
                json!({ "id": "m", "peerId": long_id, "timestamp": T1 }),
                "History message at index 1: \"peerId\" is longer than 256 bytes",
            ),
            (
                json!({ "id": "m", "peerId": "alice", "timestamp": long_timestamp }),
                "History message at index 1: \"timestamp\" is longer than 64 bytes",
            ),
            (
                json!({
                    "id": "m",
                    "peerId": "alice",
                    "timestamp": T1,
                    "text": "x".repeat(MAX_BODY_BYTES),
                }),
                "History message at index 1: larger than 8388608 bytes",
            ),
        ];
        for (malformed, expected) in cases {
            let error = db
                .apply(
                    &[message("new", "alice", T2), malformed.clone()],
                    &["kept".to_string()],
                )
                .unwrap_err();
            assert_eq!(error.to_string(), expected);
            assert!(matches!(error, AppError::InvalidInput(_)), "{error:?}");
        }

        assert_eq!(ids(&db.load_all().unwrap()), ["kept"]);
    }

    #[test]
    fn the_file_is_opened_in_wal_mode_and_survives_reopening() {
        let directory = created_test_directory("history-reopen");
        let path = directory.join(HISTORY_FILE);
        let mut opened = HistoryDb::open(&path).unwrap();
        assert!(!opened.reset);
        assert_eq!(pragma(&opened.db, "journal_mode"), "wal");
        assert_eq!(pragma(&opened.db, "synchronous"), "1");
        opened.db.apply(&[message("m1", "alice", T1)], &[]).unwrap();
        drop(opened);

        let reopened = HistoryDb::open(&path).unwrap();
        assert_eq!(ids(&reopened.db.load_all().unwrap()), ["m1"]);
        drop(reopened);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn an_empty_file_is_migrated_to_the_current_schema() {
        let directory = created_test_directory("history-empty");
        let path = directory.join(HISTORY_FILE);
        std::fs::File::create(&path).unwrap();

        let mut opened = HistoryDb::open(&path).unwrap();

        assert!(!opened.reset);
        assert_eq!(
            pragma(&opened.db, "user_version"),
            MIGRATIONS.len().to_string()
        );
        let tables: Vec<String> = opened
            .db
            .conn
            .prepare("SELECT name FROM sqlite_master ORDER BY name")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(
            tables,
            [
                "messages",
                "messages_peer_ts_seq",
                "meta",
                "sqlite_autoindex_messages_1",
                "sqlite_autoindex_meta_1"
            ]
        );
        opened.db.apply(&[message("m1", "alice", T1)], &[]).unwrap();
        assert_eq!(ids(&opened.db.load_all().unwrap()), ["m1"]);
        drop(opened);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_database_from_a_newer_version_is_reset() {
        let directory = created_test_directory("history-newer");
        let path = directory.join(HISTORY_FILE);
        {
            let conn = rusqlite::Connection::open(&path).unwrap();
            conn.pragma_update(None, "user_version", 99).unwrap();
        }

        let opened = HistoryDb::open(&path).unwrap();

        assert!(opened.reset);
        assert_eq!(
            pragma(&opened.db, "user_version"),
            MIGRATIONS.len().to_string()
        );
        assert!(opened.db.load_all().unwrap().is_empty());
        drop(opened);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_path_that_cannot_be_opened_is_an_error_and_nothing_is_created() {
        let directory = created_test_directory("history-unopenable");
        let path = directory.join(HISTORY_FILE);
        std::fs::create_dir(&path).unwrap();

        let error = HistoryDb::open(&path).err().unwrap();

        assert!(
            error
                .to_string()
                .starts_with("Message history could not be opened: "),
            "{error}"
        );
        assert!(path.is_dir());
        assert_eq!(files_in(&directory), [HISTORY_FILE]);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_corrupt_file_is_deleted_with_its_sidecars_and_a_new_history_started() {
        let directory = created_test_directory("history-corrupt");
        let path = directory.join(HISTORY_FILE);
        std::fs::write(&path, b"this is not an SQLite database\n".repeat(200)).unwrap();
        let stale = b"left over from the damaged file";
        for suffix in ["-wal", "-journal"] {
            std::fs::write(directory.join(format!("{HISTORY_FILE}{suffix}")), stale).unwrap();
        }

        let mut opened = HistoryDb::open(&path).unwrap();

        assert!(opened.reset);
        assert!(opened.db.load_all().unwrap().is_empty());
        for suffix in ["-wal", "-journal"] {
            let sidecar = directory.join(format!("{HISTORY_FILE}{suffix}"));
            assert_ne!(
                std::fs::read(&sidecar).ok().as_deref(),
                Some(stale.as_slice()),
                "{suffix}"
            );
        }
        opened.db.apply(&[message("m1", "alice", T1)], &[]).unwrap();
        assert_eq!(ids(&opened.db.load_all().unwrap()), ["m1"]);
        drop(opened);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_damaged_page_is_found_at_open_and_the_history_reset() {
        let directory = created_test_directory("history-damaged");
        let path = directory.join(HISTORY_FILE);
        {
            let mut opened = HistoryDb::open(&path).unwrap();
            let many: Vec<Value> = (0..400)
                .map(|n| message(&format!("m{n}"), "alice", T1))
                .collect();
            opened.db.apply(&many, &[]).unwrap();
        }
        // Keep the header (page 1) intact and scribble over a later page.
        let mut bytes = std::fs::read(&path).unwrap();
        assert!(bytes.len() > 4 * 4096, "{}", bytes.len());
        bytes[3 * 4096..3 * 4096 + 512].fill(0xA5);
        std::fs::write(&path, &bytes).unwrap();

        let opened = HistoryDb::open(&path).unwrap();

        assert!(opened.reset);
        assert!(opened.db.load_all().unwrap().is_empty());
        drop(opened);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
