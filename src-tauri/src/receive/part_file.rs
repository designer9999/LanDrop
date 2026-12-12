//! Part files: the one owner of a receive's partial file, the startup sweep
//! of those a crash left behind, and the final rename that never replaces an
//! existing file.

use std::path::{Path, PathBuf};

use crate::error::AppError;

const PART_FILE_CREATE_ATTEMPTS: usize = 16;

const PART_FILE_PREFIX: &str = ".landrop-";
const PART_FILE_SUFFIX: &str = ".part";

/// Exactly the names `create_partial_file` generates: `.landrop-<uuid>.part`
/// with a lowercase hyphenated UUID. Nothing else is ever swept.
fn is_part_file_name(name: &str) -> bool {
    name.strip_prefix(PART_FILE_PREFIX)
        .and_then(|rest| rest.strip_suffix(PART_FILE_SUFFIX))
        .is_some_and(|id| {
            uuid::Uuid::try_parse(id).is_ok_and(|uuid| uuid.hyphenated().to_string() == id)
        })
}

/// `dd.mm.yyyy`, the subfolder name used when receives are sorted by date.
fn is_date_folder_name(name: &str) -> bool {
    name.len() == 10
        && name.bytes().enumerate().all(|(index, byte)| match index {
            2 | 5 => byte == b'.',
            _ => byte.is_ascii_digit(),
        })
}

/// Delete one stale part file. "Stale" means last written before this run
/// started: a part file of a receive in flight is always newer.
fn remove_stale_part_file(path: &Path, started: std::time::SystemTime) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|metadata| {
        metadata.is_file()
            && metadata.modified().is_ok_and(|modified| modified < started)
            && std::fs::remove_file(path).is_ok()
    })
}

fn sweep_part_files_in(directory: &Path, started: std::time::SystemTime, is_root: bool) -> usize {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.filter_map(Result::ok) {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        // `DirEntry::file_type` does not follow links.
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_file() && is_part_file_name(name) {
            removed += usize::from(remove_stale_part_file(&entry.path(), started));
        } else if is_root && kind.is_dir() && is_date_folder_name(name) {
            removed += sweep_part_files_in(&entry.path(), started, false);
        }
    }
    removed
}

/// Delete part files that an earlier run left behind (crash, kill, power
/// loss) in the receive roots and their date subfolders, which is where
/// `receive_file` creates them. Only regular files with the exact part-file
/// name, last written before `started`, are removed. Returns the count.
/// Blocking filesystem work: run it off the async workers.
pub(crate) fn sweep_stale_part_files(roots: &[PathBuf], started: std::time::SystemTime) -> usize {
    let mut swept: Vec<&PathBuf> = Vec::new();
    let mut removed = 0;
    for root in roots {
        if swept.contains(&root) {
            continue;
        }
        swept.push(root);
        removed += sweep_part_files_in(root, started, true);
    }
    removed
}

static RECEIVE_FINALIZE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Owns one partial receive file. Dropping it deletes the file unless the
/// receive finalized it, so no exit path can orphan one: an error, a cancelled
/// session, or the app quitting mid-receive.
pub(super) struct PartFile {
    path: PathBuf,
    finalized: bool,
}

impl Drop for PartFile {
    fn drop(&mut self) {
        if !self.finalized {
            // Synchronous on purpose: this also runs when the receive future
            // is dropped, where nothing can be awaited.
            if let Err(error) = std::fs::remove_file(&self.path)
                && error.kind() != std::io::ErrorKind::NotFound
            {
                // It stays behind until the next startup sweep removes it.
                tracing::warn!(
                    %error,
                    path = %self.path.display(),
                    "could not remove a partial receive file"
                );
            }
        }
    }
}

pub(super) async fn create_partial_file(
    directory: &Path,
) -> Result<(tokio::fs::File, PartFile), AppError> {
    // Opening a file on Tokio's blocking pool can finish after the receive
    // was cancelled. Return the owner with the handle so even an uncollected
    // result closes and removes its file.
    let directory = directory.to_path_buf();
    let (file, part) = tokio::task::spawn_blocking(move || open_partial_file(&directory))
        .await
        .map_err(|e| AppError::storage(format!("Failed to create partial receive file: {e}")))??;
    Ok((tokio::fs::File::from_std(file), part))
}

fn open_partial_file(directory: &Path) -> Result<(std::fs::File, PartFile), AppError> {
    for _ in 0..PART_FILE_CREATE_ATTEMPTS {
        let path = directory.join(format!(
            "{PART_FILE_PREFIX}{}{PART_FILE_SUFFIX}",
            uuid::Uuid::new_v4()
        ));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(file) => {
                return Ok((
                    file,
                    PartFile {
                        path,
                        finalized: false,
                    },
                ));
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(AppError::storage(format!(
                    "Failed to create partial receive file {}: {error}",
                    path.display()
                )));
            }
        }
    }

    Err(AppError::storage(
        "Failed to allocate a unique partial receive file",
    ))
}

pub(super) async fn finalize_partial_file(
    part: &mut PartFile,
    desired_out_path: &Path,
) -> Result<PathBuf, AppError> {
    let partial_path = part.path.clone();
    let desired_out_path = desired_out_path.to_path_buf();
    // Directory probing and the rename block, so they run on the blocking
    // pool. The lock is taken there too: dropping this future can then never
    // release it between choosing the name and renaming.
    let out_path = tokio::task::spawn_blocking(move || {
        // Serialize final-name selection within this process so simultaneous
        // receives of the same name cannot choose and overwrite the same
        // destination.
        let _guard = RECEIVE_FINALIZE_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let out_path = deduplicate_path(&desired_out_path)?;
        std::fs::rename(&partial_path, &out_path).map_err(|e| {
            AppError::storage(format!(
                "Failed to finalize received file {}: {e}",
                out_path.display()
            ))
        })?;
        Ok::<PathBuf, AppError>(out_path)
    })
    .await
    .map_err(|e| AppError::storage(format!("Failed to finalize received file: {e}")))??;
    part.finalized = true;
    Ok(out_path)
}

/// Windows-style deduplication: file.txt → file (1).txt → file (2).txt.
fn deduplicate_path(path: &Path) -> Result<PathBuf, AppError> {
    if !path.try_exists().map_err(|e| {
        AppError::storage(format!(
            "Failed to inspect receive path {}: {e}",
            path.display()
        ))
    })? {
        return Ok(path.to_path_buf());
    }
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let ext = path.extension().and_then(|e| e.to_str());
    let parent = path.parent().unwrap_or(Path::new("."));

    for i in 1..=9999 {
        let new_name = match ext {
            Some(e) => format!("{} ({}).{}", stem, i, e),
            None => format!("{} ({})", stem, i),
        };
        let candidate = parent.join(&new_name);
        if !candidate.try_exists().map_err(|e| {
            AppError::storage(format!(
                "Failed to inspect receive path {}: {e}",
                candidate.display()
            ))
        })? {
            return Ok(candidate);
        }
    }
    Err(AppError::storage(format!(
        "Could not choose a unique destination for {}",
        path.display()
    )))
}

#[cfg(test)]
mod tests {
    use crate::test_support::test_directory;
    use std::path::Path;

    #[tokio::test]
    async fn cancelling_before_the_create_result_is_collected_removes_the_partial_file() {
        use crate::test_support::{eventually, part_files_in};
        use std::task::{Context, Waker};

        let directory = test_directory("cancel-create");
        std::fs::create_dir_all(&directory).unwrap();
        {
            let mut opening = Box::pin(super::create_partial_file(&directory));
            // Start the worker, then leave its result uncollected even after
            // the file is visible. The receive can be cancelled in this gap.
            let first = opening
                .as_mut()
                .poll(&mut Context::from_waker(Waker::noop()));
            assert!(eventually(|| part_files_in(&directory).len() == 1).await);
            drop(first);
        }
        assert!(eventually(|| part_files_in(&directory).is_empty()).await);
        std::fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn deduplicates_existing_destination_names() {
        use super::deduplicate_path;

        let directory = test_directory("dedup");
        std::fs::create_dir_all(&directory).expect("create test directory");

        // Free name is returned unchanged.
        let free = directory.join("report.pdf");
        assert_eq!(deduplicate_path(&free).expect("free name"), free);

        // First collision becomes "report (1).pdf", then "report (2).pdf".
        std::fs::write(&free, b"a").expect("create collision");
        assert_eq!(
            deduplicate_path(&free)
                .expect("first dedup")
                .file_name()
                .and_then(|n| n.to_str()),
            Some("report (1).pdf")
        );
        std::fs::write(directory.join("report (1).pdf"), b"b").expect("create collision 2");
        assert_eq!(
            deduplicate_path(&free)
                .expect("second dedup")
                .file_name()
                .and_then(|n| n.to_str()),
            Some("report (2).pdf")
        );

        // Extensionless names keep the bare " (n)" suffix.
        let bare = directory.join("LICENSE");
        std::fs::write(&bare, b"c").expect("create bare collision");
        assert_eq!(
            deduplicate_path(&bare)
                .expect("bare dedup")
                .file_name()
                .and_then(|n| n.to_str()),
            Some("LICENSE (1)")
        );

        // Multi-dot names only replace the final extension segment.
        let tarball = directory.join("archive.tar.gz");
        std::fs::write(&tarball, b"d").expect("create tarball collision");
        assert_eq!(
            deduplicate_path(&tarball)
                .expect("tarball dedup")
                .file_name()
                .and_then(|n| n.to_str()),
            Some("archive.tar (1).gz")
        );

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[test]
    fn only_exact_part_file_names_are_recognised() {
        use super::{is_date_folder_name, is_part_file_name};
        assert!(is_part_file_name(
            ".landrop-550e8400-e29b-41d4-a716-446655440000.part"
        ));
        for other in [
            "landrop-550e8400-e29b-41d4-a716-446655440000.part",
            ".landrop-550e8400-e29b-41d4-a716-446655440000.part.txt",
            ".landrop-550E8400-E29B-41D4-A716-446655440000.part",
            ".landrop-550e8400e29b41d4a716446655440000.part",
            ".landrop-{550e8400-e29b-41d4-a716-446655440000}.part",
            ".landrop-.part",
            ".landrop-notes.part",
            "movie.part",
            ".landrop-550e8400-e29b-41d4-a716-446655440000",
            "",
        ] {
            assert!(!is_part_file_name(other), "{other}");
        }
        assert!(is_date_folder_name("08.12.2026"));
        for other in [
            "8.12.2026",
            "08-12-2026",
            "08.12.26",
            "aa.bb.cccc",
            "08.12.20260",
            "",
        ] {
            assert!(!is_date_folder_name(other), "{other}");
        }
    }

    #[test]
    fn startup_sweep_removes_stale_part_files_and_nothing_else() {
        use std::time::{Duration, SystemTime};
        let root = test_directory("sweep");
        let dated = root.join("08.12.2026");
        let album = root.join("album");
        std::fs::create_dir_all(&dated).unwrap();
        std::fs::create_dir_all(&album).unwrap();
        let started = SystemTime::now();
        let part = |n: u8| format!(".landrop-550e8400-e29b-41d4-a716-4466554400{n:02}.part");
        let write = |path: &Path, age: Option<Duration>| {
            std::fs::write(path, b"partial").unwrap();
            if let Some(age) = age {
                std::fs::File::options()
                    .write(true)
                    .open(path)
                    .unwrap()
                    .set_modified(started - age)
                    .unwrap();
            }
        };
        let hour = Duration::from_secs(3600);

        // Left behind by an earlier run: in the root and in a date subfolder.
        write(&root.join(part(1)), Some(hour));
        write(&dated.join(part(2)), Some(hour));
        // Created after this run started: an in-flight receive.
        std::thread::sleep(Duration::from_millis(20));
        write(&root.join(part(3)), None);
        // Never touched: other names, other folders, directories.
        write(&root.join("holiday.part"), Some(hour));
        write(&root.join(".landrop-notes.part"), Some(hour));
        write(&root.join("report.pdf"), Some(hour));
        write(&album.join(part(4)), Some(hour));
        std::fs::create_dir_all(root.join(part(5))).unwrap();

        let removed = super::sweep_stale_part_files(&[root.clone(), root.clone()], started);
        assert_eq!(removed, 2);
        assert!(!root.join(part(1)).exists());
        assert!(!dated.join(part(2)).exists());
        assert!(
            root.join(part(3)).exists(),
            "an in-flight part file survives"
        );
        assert!(root.join("holiday.part").exists());
        assert!(root.join(".landrop-notes.part").exists());
        assert!(root.join("report.pdf").exists());
        assert!(
            album.join(part(4)).exists(),
            "only roots and date folders are swept"
        );
        assert!(root.join(part(5)).is_dir());
        // A root that does not exist is not an error.
        assert_eq!(
            super::sweep_stale_part_files(&[root.join("missing")], started),
            0
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
