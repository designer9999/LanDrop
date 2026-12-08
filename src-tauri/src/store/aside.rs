//! Moving a damaged file out of the way without losing it.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// Rename `path` to `<name>.<tag>-<now_secs>` beside it, and each existing
/// `<path><suffix>` sidecar (a database's `-wal`, say) to `<aside><suffix>`,
/// so the pair still opens together. A name that is taken, by the file or by
/// any of its sidecars, is never replaced: `-1`, `-2`, … is appended instead.
/// Nothing is deleted. Returns the new path of the file.
pub(super) fn move_aside(
    path: &Path,
    tag: &str,
    now_secs: u64,
    sidecars: &[&str],
) -> std::io::Result<PathBuf> {
    let aside = free_aside_path(path, tag, now_secs, sidecars);
    std::fs::rename(path, &aside)?;
    for suffix in sidecars {
        let sidecar = with_suffix(path, suffix);
        if std::fs::symlink_metadata(&sidecar).is_ok() {
            std::fs::rename(&sidecar, with_suffix(&aside, suffix))?;
        }
    }
    Ok(aside)
}

/// `path` with `suffix` appended to its last component.
pub(super) fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut joined = OsString::from(path.as_os_str());
    joined.push(suffix);
    PathBuf::from(joined)
}

fn free_aside_path(path: &Path, tag: &str, now_secs: u64, sidecars: &[&str]) -> PathBuf {
    let taken = |candidate: &Path| {
        std::iter::once(candidate.to_path_buf())
            .chain(sidecars.iter().map(|suffix| with_suffix(candidate, suffix)))
            .any(|name| std::fs::symlink_metadata(name).is_ok())
    };
    let base = with_suffix(path, &format!(".{tag}-{now_secs}"));
    let mut candidate = base.clone();
    let mut attempt = 0_u64;
    while taken(&candidate) {
        attempt += 1;
        candidate = with_suffix(&base, &format!("-{attempt}"));
    }
    candidate
}

#[cfg(test)]
mod tests {
    use super::{move_aside, with_suffix};
    use crate::test_support::created_test_directory;

    #[test]
    fn a_file_and_its_sidecars_move_aside_together() {
        let directory = created_test_directory("aside-sidecars");
        let path = directory.join("history.sqlite3");
        std::fs::write(&path, b"main").unwrap();
        std::fs::write(with_suffix(&path, "-wal"), b"wal").unwrap();

        let aside = move_aside(&path, "corrupt", 42, &["-wal", "-shm"]).unwrap();

        assert_eq!(aside, directory.join("history.sqlite3.corrupt-42"));
        assert_eq!(std::fs::read(&aside).unwrap(), b"main");
        assert_eq!(
            std::fs::read(directory.join("history.sqlite3.corrupt-42-wal")).unwrap(),
            b"wal"
        );
        assert!(!path.exists());
        assert!(!with_suffix(&path, "-wal").exists());
        assert!(!directory.join("history.sqlite3.corrupt-42-shm").exists());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_taken_name_is_never_replaced() {
        let directory = created_test_directory("aside-taken");
        let path = directory.join("app-state.json");
        std::fs::write(directory.join("app-state.json.unreadable-7"), b"first").unwrap();
        std::fs::write(directory.join("app-state.json.unreadable-7-1-wal"), b"x").unwrap();
        std::fs::write(&path, b"second").unwrap();

        let aside = move_aside(&path, "unreadable", 7, &["-wal"]).unwrap();

        assert_eq!(aside, directory.join("app-state.json.unreadable-7-2"));
        assert_eq!(std::fs::read(&aside).unwrap(), b"second");
        assert_eq!(
            std::fs::read(directory.join("app-state.json.unreadable-7")).unwrap(),
            b"first"
        );
        std::fs::remove_dir_all(directory).unwrap();
    }
}
