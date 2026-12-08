//! The message history: one SQLite database, `history.sqlite3` in the app
//! data directory.
//!
//! Every message is one row of `messages`. `body` is the frontend's
//! `MessageEntry` exactly as it was sent; `id`, `peer_id` and `ts` are copied
//! out of it for lookups and order. `seq` numbers rows in the order they were
//! stored, so messages with equal timestamps keep their order; a replaced
//! message keeps its `seq`, and so its place. `meta` holds the next `seq` and
//! whether the one-time import from `app-state.json` has run.
//!
//! Synchronous on purpose: the owner in `store` holds the one connection and
//! runs every call on the blocking pool.

use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, ErrorCode, OptionalExtension, TransactionBehavior, params};
use serde::Serialize;
use serde_json::value::RawValue;
use serde_json::{Map, Value};

use super::aside;
use crate::error::AppError;

/// The database's file name in the app data directory.
pub(crate) const HISTORY_FILE: &str = "history.sqlite3";

/// Files SQLite keeps beside a database. Closing the connection normally
/// checkpoints a write-ahead log into the database and removes it; one that
/// is still there belongs to the damaged file and moves aside with it, since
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
const META_IMPORTED: &str = "imported_from_store";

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

const INSERT_NEW: &str = "INSERT INTO messages (id, peer_id, ts, seq, body)
     VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (id) DO NOTHING";

/// The open history database.
pub(crate) struct HistoryDb {
    conn: Connection,
}

/// A database that opened, and where a damaged file was moved first, if one
/// was.
pub(crate) struct Opened {
    pub(crate) db: HistoryDb,
    pub(crate) quarantined: Option<PathBuf>,
}

/// What `history_import_legacy` did.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportOutcome {
    /// Messages stored. One whose id was already stored is not counted.
    pub(crate) inserted: u64,
    /// The import had already run, so nothing was stored this time.
    pub(crate) already_imported: bool,
}

/// `history_stats`: the number of messages, and the size of the database
/// file in bytes (without its write-ahead log).
#[derive(Debug, Serialize)]
pub(crate) struct HistoryStats {
    pub(crate) count: u64,
    pub(crate) bytes: u64,
}

/// Why a database did not open.
enum OpenError {
    /// The file is not a database, or fails SQLite's quick check.
    Damaged(String),
    /// Anything else. The file is left exactly as it is.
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

/// The tag a damaged database is moved aside with (`<file>.corrupt-<secs>`).
const DAMAGED_TAG: &str = "corrupt";

/// Whether a damaged copy of the database at `path` was ever moved aside
/// beside it, so messages may exist that the open database does not hold.
/// True as well when the folder cannot be read.
pub(crate) fn has_damaged_copy(path: &Path) -> bool {
    let (Some(folder), Some(name)) = (path.parent(), path.file_name()) else {
        return true;
    };
    let prefix = format!("{}.{DAMAGED_TAG}-", name.to_string_lossy());
    let Ok(entries) = std::fs::read_dir(folder) else {
        return true;
    };
    entries
        .flatten()
        .any(|entry| entry.file_name().to_string_lossy().starts_with(&prefix))
}

impl HistoryDb {
    /// Open the database at `path`, creating it when there is none. A file
    /// that is not a database or fails SQLite's quick check is moved aside to
    /// `history.sqlite3.corrupt-<now_secs>` (with its `-wal`), never deleted,
    /// and a new history is started. Any other failure (a newer schema, a
    /// locked or unreadable file) leaves the file as it is and opens nothing.
    pub(crate) fn open(path: &Path, now_secs: u64) -> Result<Opened, AppError> {
        let damage = match Self::open_file(path) {
            Ok(db) => {
                return Ok(Opened {
                    db,
                    quarantined: None,
                });
            }
            Err(OpenError::Failed(reason)) => return Err(open_failed(reason)),
            Err(OpenError::Damaged(reason)) => reason,
        };
        tracing::warn!(path = %path.display(), %damage, "message history is damaged; moving it aside");
        let aside = aside::move_aside(path, DAMAGED_TAG, now_secs, SIDECARS).map_err(|error| {
            open_failed(format!(
                "it is damaged ({damage}) and could not be moved aside: {error}"
            ))
        })?;
        let db = Self::open_file(path).map_err(|error| open_failed(error.reason()))?;
        Ok(Opened {
            db,
            quarantined: Some(aside),
        })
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
            return Err(OpenError::Failed(format!(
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

    /// Up to `limit` messages of one conversation, oldest first: the latest
    /// ones, or with `before` the ones just older than that message.
    pub(crate) fn load_conversation(
        &self,
        peer_id: &str,
        before: Option<&str>,
        limit: u32,
    ) -> Result<Vec<Box<RawValue>>, AppError> {
        let mut bodies = match before {
            None => {
                let mut statement = self
                    .conn
                    .prepare(
                        "SELECT id, body FROM messages WHERE peer_id = ?1
                         ORDER BY ts DESC, seq DESC LIMIT ?2",
                    )
                    .map_err(read_failed)?;
                let rows = statement
                    .query_map(params![peer_id, limit], |row| {
                        Ok((row.get(0)?, row.get(1)?))
                    })
                    .map_err(read_failed)?;
                collect_bodies(rows)?
            }
            Some(before) => {
                let (ts, seq): (String, i64) = self
                    .conn
                    .query_row(
                        "SELECT ts, seq FROM messages WHERE id = ?1 AND peer_id = ?2",
                        [before, peer_id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()
                    .map_err(read_failed)?
                    .ok_or_else(|| {
                        AppError::invalid_input(format!(
                            "No message {before} in the conversation with {peer_id}"
                        ))
                    })?;
                let mut statement = self
                    .conn
                    .prepare(
                        "SELECT id, body FROM messages WHERE peer_id = ?1 AND (ts, seq) < (?2, ?3)
                         ORDER BY ts DESC, seq DESC LIMIT ?4",
                    )
                    .map_err(read_failed)?;
                let rows = statement
                    .query_map(params![peer_id, ts, seq, limit], |row| {
                        Ok((row.get(0)?, row.get(1)?))
                    })
                    .map_err(read_failed)?;
                collect_bodies(rows)?
            }
        };
        bodies.reverse();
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
        store_rows(&tx, &rows, UPSERT).map_err(write_failed)?;
        tx.commit().map_err(write_failed)
    }

    /// The one-time import of the messages that `app-state.json` held. Runs
    /// once per database: afterwards it stores nothing and says so. A
    /// message whose id is already stored is kept as it is. Every message is
    /// checked first; one malformed message rejects the whole import.
    pub(crate) fn import_legacy(&mut self, messages: &[Value]) -> Result<ImportOutcome, AppError> {
        let rows = validate(messages)?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        if meta_value(&tx, META_IMPORTED)
            .map_err(write_failed)?
            .is_some()
        {
            return Ok(ImportOutcome {
                inserted: 0,
                already_imported: true,
            });
        }
        let inserted = store_rows(&tx, &rows, INSERT_NEW).map_err(write_failed)?;
        tx.execute(
            "INSERT INTO meta (key, value)
             VALUES (?1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
            [META_IMPORTED],
        )
        .map_err(write_failed)?;
        tx.commit().map_err(write_failed)?;
        Ok(ImportOutcome {
            inserted,
            already_imported: false,
        })
    }

    /// Whether the one-time import has run.
    pub(crate) fn is_imported(&self) -> Result<bool, AppError> {
        Ok(meta_value(&self.conn, META_IMPORTED)
            .map_err(read_failed)?
            .is_some())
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

    pub(crate) fn stats(&self) -> Result<HistoryStats, AppError> {
        // SQLite counts in signed 64-bit integers; none of these is negative.
        let (count, pages, page_size): (i64, i64, i64) = self
            .conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM messages),
                        (SELECT page_count FROM pragma_page_count()),
                        (SELECT page_size FROM pragma_page_size())",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(read_failed)?;
        let unsigned = |value: i64| u64::try_from(value).unwrap_or(0);
        Ok(HistoryStats {
            count: unsigned(count),
            bytes: unsigned(pages).saturating_mul(unsigned(page_size)),
        })
    }
}

fn user_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
}

fn meta_value(conn: &Connection, key: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
        row.get(0)
    })
    .optional()
}

/// Run `sql` for every row with the next free `seq` numbers. Returns how many
/// rows it changed.
fn store_rows(conn: &Connection, rows: &[Row<'_>], sql: &str) -> rusqlite::Result<u64> {
    if rows.is_empty() {
        return Ok(0);
    }
    let mut seq: i64 = conn.query_row(
        "SELECT COALESCE(
             (SELECT CAST(value AS INTEGER) FROM meta WHERE key = ?1),
             (SELECT COALESCE(MAX(seq), 0) + 1 FROM messages)
         )",
        [META_NEXT_SEQ],
        |row| row.get(0),
    )?;
    let mut statement = conn.prepare(sql)?;
    let mut changed = 0_u64;
    for row in rows {
        let count = statement.execute(params![row.id, row.peer_id, row.ts, seq, row.body])?;
        changed += u64::try_from(count).unwrap_or(0);
        seq += 1;
    }
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params![META_NEXT_SEQ, seq],
    )?;
    Ok(changed)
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
    use super::{HISTORY_FILE, HistoryDb, ImportOutcome, MAX_BODY_BYTES, MIGRATIONS};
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
        assert_eq!(db.stats().unwrap().count, 3);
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

            let error = db
                .import_legacy(&[message("new", "alice", T2), malformed])
                .unwrap_err();
            assert_eq!(error.to_string(), expected);
        }

        assert_eq!(ids(&db.load_all().unwrap()), ["kept"]);
        assert!(!db.is_imported().unwrap());
    }

    #[test]
    fn the_legacy_import_runs_once_and_never_overwrites_a_stored_message() {
        let mut db = memory();
        let mut live = message("m2", "alice", T2);
        live["text"] = json!("newer than the legacy copy");
        db.apply(std::slice::from_ref(&live), &[]).unwrap();
        assert!(!db.is_imported().unwrap());

        let outcome = db
            .import_legacy(&[
                message("m1", "alice", T1),
                message("m2", "alice", T2),
                message("m1", "alice", T1),
                message("m3", "bob", T3),
            ])
            .unwrap();

        assert_eq!(
            outcome,
            ImportOutcome {
                inserted: 2,
                already_imported: false
            }
        );
        assert!(db.is_imported().unwrap());
        let loaded = db.load_all().unwrap();
        assert_eq!(ids(&loaded), ["m1", "m2", "m3"]);
        assert_eq!(parsed(&loaded[1]), live);

        // A second import changes nothing, even for messages never stored
        // or deleted since.
        db.apply(&[], &["m3".to_string()]).unwrap();
        let again = db
            .import_legacy(&[message("m3", "bob", T3), message("m4", "bob", T3)])
            .unwrap();
        assert_eq!(
            again,
            ImportOutcome {
                inserted: 0,
                already_imported: true
            }
        );
        assert_eq!(ids(&db.load_all().unwrap()), ["m1", "m2"]);
    }

    #[test]
    fn imported_messages_with_equal_timestamps_keep_their_array_order() {
        let mut db = memory();
        db.import_legacy(&[
            message("z", "alice", T1),
            message("a", "alice", T1),
            message("m", "bob", T1),
        ])
        .unwrap();

        assert_eq!(ids(&db.load_all().unwrap()), ["z", "a", "m"]);
    }

    #[test]
    fn a_conversation_pages_backwards_from_a_message() {
        let mut db = memory();
        let alice: Vec<Value> = (1..=5)
            .map(|n| {
                message(
                    &format!("a{n}"),
                    "alice",
                    &format!("2026-12-08T10:00:0{n}.000Z"),
                )
            })
            .chain(["e1", "e2", "e3"].map(|id| message(id, "alice", "2026-12-08T10:00:09.000Z")))
            .collect();
        db.apply(&alice, &[]).unwrap();
        db.apply(&[message("b1", "bob", T1)], &[]).unwrap();

        let page = |before: Option<&str>, limit| {
            ids(&db.load_conversation("alice", before, limit).unwrap())
        };
        assert_eq!(page(None, 2), ["e2", "e3"]);
        assert_eq!(page(Some("e2"), 1), ["e1"]);
        assert_eq!(page(Some("e1"), 2), ["a4", "a5"]);
        assert_eq!(page(Some("a4"), 2), ["a2", "a3"]);
        assert_eq!(page(Some("a2"), 10), ["a1"]);
        assert!(page(Some("a1"), 10).is_empty());
        assert!(page(None, 0).is_empty());
        assert_eq!(ids(&db.load_conversation("bob", None, 10).unwrap()), ["b1"]);
        assert!(db.load_conversation("carol", None, 10).unwrap().is_empty());

        let error = db.load_conversation("alice", Some("b1"), 10).unwrap_err();
        assert_eq!(
            error.to_string(),
            "No message b1 in the conversation with alice"
        );
        assert!(matches!(error, AppError::InvalidInput(_)));
    }

    #[test]
    fn stats_count_messages_and_measure_the_database() {
        let mut db = memory();
        assert_eq!(db.stats().unwrap().count, 0);

        db.apply(&[message("m1", "alice", T1), message("m2", "bob", T2)], &[])
            .unwrap();

        let stats = db.stats().unwrap();
        assert_eq!(stats.count, 2);
        assert!(stats.bytes > 0);
    }

    #[test]
    fn the_file_is_opened_in_wal_mode_and_survives_reopening() {
        let directory = created_test_directory("history-reopen");
        let path = directory.join(HISTORY_FILE);
        let mut opened = HistoryDb::open(&path, 1).unwrap();
        assert!(opened.quarantined.is_none());
        assert_eq!(pragma(&opened.db, "journal_mode"), "wal");
        assert_eq!(pragma(&opened.db, "synchronous"), "1");
        opened.db.apply(&[message("m1", "alice", T1)], &[]).unwrap();
        drop(opened);

        let reopened = HistoryDb::open(&path, 2).unwrap();
        assert_eq!(ids(&reopened.db.load_all().unwrap()), ["m1"]);
        drop(reopened);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn an_empty_file_is_migrated_to_the_current_schema() {
        let directory = created_test_directory("history-empty");
        let path = directory.join(HISTORY_FILE);
        std::fs::File::create(&path).unwrap();

        let mut opened = HistoryDb::open(&path, 1).unwrap();

        assert!(opened.quarantined.is_none());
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
        assert_eq!(opened.db.stats().unwrap().count, 1);
        drop(opened);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_database_from_a_newer_version_is_refused_and_left_alone() {
        let directory = created_test_directory("history-newer");
        let path = directory.join(HISTORY_FILE);
        {
            let conn = rusqlite::Connection::open(&path).unwrap();
            conn.pragma_update(None, "user_version", 99).unwrap();
        }
        let before = std::fs::read(&path).unwrap();

        let error = HistoryDb::open(&path, 1).err().unwrap();

        assert_eq!(
            error.to_string(),
            "Message history could not be opened: it was written by a newer \
             version of LanDrop (schema 99, this version reads up to 1)"
        );
        assert!(matches!(error, AppError::Storage(_)));
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(files_in(&directory), [HISTORY_FILE]);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_path_that_cannot_be_opened_is_an_error_and_nothing_is_created() {
        let directory = created_test_directory("history-unopenable");
        let path = directory.join(HISTORY_FILE);
        std::fs::create_dir(&path).unwrap();

        let error = HistoryDb::open(&path, 1).err().unwrap();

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
    fn a_corrupt_file_is_moved_aside_and_a_new_history_started() {
        let directory = created_test_directory("history-corrupt");
        let path = directory.join(HISTORY_FILE);
        let garbage = b"this is not an SQLite database\n".repeat(200);
        std::fs::write(&path, &garbage).unwrap();

        let mut opened = HistoryDb::open(&path, 1_765_200_000).unwrap();

        let aside = directory.join("history.sqlite3.corrupt-1765200000");
        assert_eq!(opened.quarantined.as_deref(), Some(aside.as_path()));
        assert_eq!(std::fs::read(&aside).unwrap(), garbage);
        assert!(opened.db.load_all().unwrap().is_empty());
        opened.db.apply(&[message("m1", "alice", T1)], &[]).unwrap();
        assert_eq!(ids(&opened.db.load_all().unwrap()), ["m1"]);
        drop(opened);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_damaged_page_is_found_at_open_and_the_file_moved_aside() {
        let directory = created_test_directory("history-damaged");
        let path = directory.join(HISTORY_FILE);
        {
            let mut opened = HistoryDb::open(&path, 1).unwrap();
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

        let opened = HistoryDb::open(&path, 9).unwrap();

        let aside = directory.join("history.sqlite3.corrupt-9");
        assert_eq!(opened.quarantined.as_deref(), Some(aside.as_path()));
        assert_eq!(std::fs::read(&aside).unwrap(), bytes);
        assert!(opened.db.load_all().unwrap().is_empty());
        drop(opened);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
