//! The frontend's state file, `app-state.json`. The store plugin keeps it in
//! the app data directory (`tauri_plugin_store::resolve_store_path` resolves
//! a relative store path against `BaseDirectory::AppData`). Two operations
//! the frontend cannot do itself: a backup before its format changes, and
//! moving aside a file it could not read. Neither deletes or replaces a file.

use std::fs::{File, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use super::aside;
use crate::error::AppError;
use crate::logging::warn_on_err;

/// The store plugin's file name, as the frontend opens it.
pub(crate) const APP_STATE_FILE: &str = "app-state.json";

/// The copy taken before the first write of the version 3 snapshot.
const V2_BACKUP_FILE: &str = "app-state.v2.backup.json";

/// Copy `state_file` to `app-state.v2.backup.json` beside it, unless that
/// backup already exists. Returns whether a copy was written: `false` when
/// the backup exists (it is never replaced) or there is no state file. A
/// copy that fails partway is removed again, so a backup that exists is
/// always complete.
pub(crate) fn backup(state_file: &Path) -> Result<bool, AppError> {
    let mut source = match File::open(state_file) {
        Ok(source) => source,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(AppError::io("Could not read app-state.json", error)),
    };
    let backup_file = state_file.with_file_name(V2_BACKUP_FILE);
    let mut target = match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&backup_file)
    {
        Ok(target) => target,
        Err(error) if error.kind() == ErrorKind::AlreadyExists => return Ok(false),
        Err(error) => {
            return Err(AppError::io(
                format!("Could not create {V2_BACKUP_FILE}"),
                error,
            ));
        }
    };
    let copied = std::io::copy(&mut source, &mut target).and_then(|_| target.sync_all());
    if let Err(error) = copied {
        drop(target);
        warn_on_err(
            std::fs::remove_file(&backup_file),
            "remove an incomplete state backup",
        );
        return Err(AppError::io(
            format!("Could not write {V2_BACKUP_FILE}"),
            error,
        ));
    }
    Ok(true)
}

/// Move an unreadable `state_file` aside to
/// `app-state.json.unreadable-<now_secs>` so the next launch starts clean.
/// Returns its new path, or `None` when there is no state file. Only a file
/// whose bytes can be read but are not what the store plugin reads (a JSON
/// object) is moved. A file the plugin can read is refused, and so is one
/// that cannot be read right now (locked, not permitted): either is left in
/// place, since it may read at the next start, and a version 2 file that was
/// never imported still holds every message.
pub(crate) fn quarantine_unreadable(
    state_file: &Path,
    now_secs: u64,
) -> Result<Option<PathBuf>, AppError> {
    match std::fs::read(state_file) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(AppError::io("Could not read app-state.json", error)),
        Ok(bytes)
            if serde_json::from_slice::<serde_json::Map<String, serde_json::Value>>(&bytes)
                .is_ok() =>
        {
            return Err(AppError::invalid_input(
                "app-state.json can be read, so it was left in place",
            ));
        }
        Ok(_) => {}
    }
    let aside = aside::move_aside(state_file, "unreadable", now_secs, &[])
        .map_err(|error| AppError::io("Could not move app-state.json aside", error))?;
    tracing::warn!(path = %aside.display(), "moved an unreadable app-state.json aside");
    Ok(Some(aside))
}

#[cfg(test)]
mod tests {
    use super::{APP_STATE_FILE, backup, quarantine_unreadable};
    use crate::error::AppError;
    use crate::test_support::created_test_directory;

    const STATE: &[u8] = br#"{"app-state":{"version":2,"messages":[]}}"#;

    #[test]
    fn the_backup_is_written_once_and_never_replaced() {
        let directory = created_test_directory("state-backup");
        let state_file = directory.join(APP_STATE_FILE);
        let backup_file = directory.join("app-state.v2.backup.json");
        std::fs::write(&state_file, STATE).unwrap();

        assert!(backup(&state_file).unwrap());
        assert_eq!(std::fs::read(&backup_file).unwrap(), STATE);
        assert_eq!(std::fs::read(&state_file).unwrap(), STATE);

        std::fs::write(&state_file, br#"{"app-state":{"version":3}}"#).unwrap();
        assert!(!backup(&state_file).unwrap());
        assert_eq!(std::fs::read(&backup_file).unwrap(), STATE);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn without_a_state_file_there_is_nothing_to_back_up() {
        let directory = created_test_directory("state-backup-none");
        let state_file = directory.join(APP_STATE_FILE);

        assert!(!backup(&state_file).unwrap());

        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 0);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn an_unreadable_state_file_is_moved_aside_with_its_bytes() {
        let directory = created_test_directory("state-quarantine");
        let state_file = directory.join(APP_STATE_FILE);
        let damaged = b"{\"app-state\":{\"version\":2,\"mess\0\0\0";
        std::fs::write(&state_file, damaged).unwrap();

        let moved = quarantine_unreadable(&state_file, 1_765_200_000).unwrap();

        let aside = directory.join("app-state.json.unreadable-1765200000");
        assert_eq!(moved.as_deref(), Some(aside.as_path()));
        assert_eq!(std::fs::read(&aside).unwrap(), damaged);
        assert!(!state_file.exists());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_readable_state_file_is_left_in_place() {
        let directory = created_test_directory("state-quarantine-readable");
        let state_file = directory.join(APP_STATE_FILE);
        std::fs::write(&state_file, STATE).unwrap();

        let error = quarantine_unreadable(&state_file, 1).unwrap_err();

        assert_eq!(
            error.to_string(),
            "app-state.json can be read, so it was left in place"
        );
        assert!(matches!(error, AppError::InvalidInput(_)));
        assert_eq!(std::fs::read(&state_file).unwrap(), STATE);
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 1);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_state_file_that_cannot_be_read_right_now_is_left_in_place() {
        // Locked by another program, or not permitted: it may read at the next
        // start, and a version 2 file still holds every message. A directory
        // in its place fails the read the same way.
        let directory = created_test_directory("state-quarantine-io");
        let state_file = directory.join(APP_STATE_FILE);
        std::fs::create_dir(&state_file).unwrap();

        let error = quarantine_unreadable(&state_file, 1).unwrap_err();

        assert_eq!(error.code(), "io", "{error:?}");
        assert!(state_file.is_dir());
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 1);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_json_value_that_is_not_an_object_counts_as_unreadable() {
        // The store plugin reads the file as a JSON object and fails on
        // anything else.
        let directory = created_test_directory("state-quarantine-array");
        let state_file = directory.join(APP_STATE_FILE);
        std::fs::write(&state_file, b"[1, 2]").unwrap();

        let moved = quarantine_unreadable(&state_file, 5).unwrap();

        assert_eq!(moved, Some(directory.join("app-state.json.unreadable-5")));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn without_a_state_file_nothing_is_moved() {
        let directory = created_test_directory("state-quarantine-none");

        let moved = quarantine_unreadable(&directory.join(APP_STATE_FILE), 1).unwrap();

        assert_eq!(moved, None);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
