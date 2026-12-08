//! Where a received file goes: the receive root, its date folder, a nested
//! folder that cannot escape the root, and enough free space.

use std::path::{Path, PathBuf};

use crate::error::AppError;

const DISK_SPACE_RESERVE_BYTES: u64 = 10_000_000;

/// Where files go when no receive folder is configured.
pub(crate) fn default_receive_root(data_dir: &Path) -> PathBuf {
    #[cfg(target_os = "android")]
    {
        data_dir.join("files").join("received")
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = data_dir;
        PathBuf::from(dirs_next_downloads())
    }
}

pub(super) async fn ensure_receive_directory(
    base_dir: &Path,
    parent: &Path,
) -> Result<PathBuf, AppError> {
    tokio::fs::create_dir_all(base_dir).await.map_err(|e| {
        AppError::storage(format!(
            "Failed to create receive directory {}: {e}",
            base_dir.display()
        ))
    })?;
    let canonical_base = tokio::fs::canonicalize(base_dir).await.map_err(|e| {
        AppError::storage(format!(
            "Failed to resolve receive directory {}: {e}",
            base_dir.display()
        ))
    })?;

    // Check the nearest existing ancestor before creating missing nested
    // directories. This rejects a pre-existing symlink/junction that escapes the
    // selected receive root before create_dir_all can follow it.
    let mut existing_ancestor = parent.to_path_buf();
    loop {
        match tokio::fs::symlink_metadata(&existing_ancestor).await {
            Ok(_) => break,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if !existing_ancestor.pop() {
                    return Err(AppError::storage("Receive path has no existing ancestor"));
                }
            }
            Err(error) => {
                return Err(AppError::storage(format!(
                    "Failed to inspect receive directory {}: {error}",
                    existing_ancestor.display()
                )));
            }
        }
    }

    let canonical_ancestor = tokio::fs::canonicalize(&existing_ancestor)
        .await
        .map_err(|e| {
            AppError::storage(format!(
                "Failed to resolve receive directory {}: {e}",
                existing_ancestor.display()
            ))
        })?;
    if !canonical_ancestor.starts_with(&canonical_base) {
        return Err(AppError::storage(
            "Receive directory escapes the configured root",
        ));
    }

    tokio::fs::create_dir_all(parent).await.map_err(|e| {
        AppError::storage(format!(
            "Failed to create receive directory {}: {e}",
            parent.display()
        ))
    })?;
    let canonical_parent = tokio::fs::canonicalize(parent).await.map_err(|e| {
        AppError::storage(format!(
            "Failed to resolve receive directory {}: {e}",
            parent.display()
        ))
    })?;
    if !canonical_parent.starts_with(&canonical_base) {
        return Err(AppError::storage(
            "Receive directory escapes the configured root",
        ));
    }

    Ok(canonical_base)
}

pub(super) fn check_disk_space(path: &Path, needed: u64) -> Result<(), AppError> {
    let required = needed
        .checked_add(DISK_SPACE_RESERVE_BYTES)
        .ok_or_else(|| AppError::storage("File size exceeds supported disk-space accounting"))?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;

        let dir = path.parent().unwrap_or(path);
        let wide: Vec<u16> = dir
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let mut free_bytes: u64 = 0;
        #[expect(unsafe_code, reason = "disk-space query requires the Win32 FFI call")]
        let result = unsafe {
            windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
                windows::core::PCWSTR(wide.as_ptr()),
                Some(&mut free_bytes),
                None,
                None,
            )
        };

        if result.is_ok() && free_bytes < required {
            return Err(AppError::DiskFull {
                needed: format_size(needed),
                available: format_size(free_bytes),
            });
        }
    }

    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    {
        use std::ffi::CString;
        let dir = path.parent().unwrap_or(path);
        let dir_str = dir.to_string_lossy().to_string();
        if let Ok(c_path) = CString::new(dir_str) {
            #[expect(unsafe_code, reason = "statvfs requires a zeroed out-parameter")]
            let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
            #[expect(unsafe_code, reason = "disk-space query requires the libc FFI call")]
            let result = unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) };
            if result == 0 {
                let free_bytes = (stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64);
                if free_bytes < required {
                    return Err(AppError::DiskFull {
                        needed: format_size(needed),
                        available: format_size(free_bytes),
                    });
                }
            }
        }
    }

    #[cfg(not(any(
        target_os = "windows",
        target_os = "linux",
        target_os = "macos",
        target_os = "android"
    )))]
    {
        let _ = (path, needed, required);
    }

    Ok(())
}

#[cfg(any(
    target_os = "windows",
    target_os = "linux",
    target_os = "macos",
    target_os = "android"
))]
fn format_size(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{} B", bytes)
    } else if bytes < 1024 * 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    } else if bytes < 1024 * 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{:.1} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    }
}

#[cfg(not(target_os = "android"))]
fn dirs_next_downloads() -> String {
    if let Some(user_dirs) = directories::UserDirs::new() {
        if let Some(downloads) = user_dirs.download_dir() {
            return downloads.to_string_lossy().to_string();
        }
        // Linux fallback: ~/Downloads if XDG_DOWNLOAD_DIR isn't set
        // (xdg-user-dirs isn't installed on minimal distros like Arch)
        let fallback = user_dirs.home_dir().join("Downloads");
        crate::logging::debug_on_err(
            std::fs::create_dir_all(&fallback),
            "create the fallback Downloads folder",
        );
        return fallback.to_string_lossy().to_string();
    }
    // Last resort: HOME env var (current_dir is read-only inside AppImage mount)
    if let Ok(home) = std::env::var("HOME") {
        let fallback = std::path::PathBuf::from(home).join("Downloads");
        crate::logging::debug_on_err(
            std::fs::create_dir_all(&fallback),
            "create the fallback Downloads folder",
        );
        return fallback.to_string_lossy().to_string();
    }
    std::env::current_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| ".".to_string())
}

pub(super) fn resolve_receive_base_dir(
    out_folder: &str,
    sort_by_date: bool,
    default_dir: Option<&Path>,
) -> Result<PathBuf, AppError> {
    let mut base_dir = if out_folder.is_empty() {
        if let Some(directory) = default_dir {
            directory.to_owned()
        } else {
            #[cfg(target_os = "android")]
            {
                return Err(AppError::storage("Android receive storage is unavailable"));
            }
            #[cfg(not(target_os = "android"))]
            {
                PathBuf::from(dirs_next_downloads())
            }
        }
    } else {
        PathBuf::from(out_folder)
    };

    if sort_by_date {
        let date_folder = chrono::Local::now().format("%d.%m.%Y").to_string();
        base_dir = base_dir.join(date_folder);
    }

    Ok(base_dir)
}

#[cfg(test)]
mod tests {
    use crate::error::AppError;
    use crate::test_support::test_directory;

    #[test]
    fn resolves_receive_base_dir_with_and_without_date_folder() {
        use super::resolve_receive_base_dir;

        let root = test_directory("base-dir");
        let folder = root.to_string_lossy().into_owned();

        assert_eq!(
            resolve_receive_base_dir(&folder, false, None).unwrap(),
            root
        );

        let dated = resolve_receive_base_dir(&folder, true, None).unwrap();
        assert_eq!(dated.parent(), Some(root.as_path()));
        let date_folder = dated
            .file_name()
            .and_then(|n| n.to_str())
            .expect("date folder name");
        // dd.mm.yyyy
        assert_eq!(date_folder.len(), 10);
        let parts: Vec<&str> = date_folder.split('.').collect();
        assert_eq!(parts.len(), 3);
        assert!(parts[0].len() == 2 && parts[0].chars().all(|c| c.is_ascii_digit()));
        assert!(parts[1].len() == 2 && parts[1].chars().all(|c| c.is_ascii_digit()));
        assert!(parts[2].len() == 4 && parts[2].chars().all(|c| c.is_ascii_digit()));

        // An empty folder falls back to the platform Downloads directory.
        #[cfg(not(target_os = "android"))]
        assert!(
            !resolve_receive_base_dir("", false, None)
                .unwrap()
                .as_os_str()
                .is_empty()
        );
        let private = root.join("files").join("received");
        assert_eq!(
            resolve_receive_base_dir("", false, Some(&private)).unwrap(),
            private
        );
        assert_eq!(
            resolve_receive_base_dir(&folder, false, Some(&private)).unwrap(),
            root
        );
    }

    #[test]
    fn disk_space_check_tells_a_full_disk_from_a_size_it_cannot_account_for() {
        use super::check_disk_space;
        use crate::session::ack::nack_reason;
        let directory = test_directory("disk-space");
        std::fs::create_dir_all(&directory).unwrap();
        let target = directory.join("file.bin");
        assert!(check_disk_space(&target, 1).is_ok());

        // More than any volume holds.
        #[cfg(any(
            target_os = "windows",
            target_os = "linux",
            target_os = "macos",
            target_os = "android"
        ))]
        {
            let error = check_disk_space(&target, u64::MAX / 2).unwrap_err();
            assert!(matches!(error, AppError::DiskFull { .. }), "{error:?}");
            let text = error.to_string();
            assert!(text.starts_with("Not enough disk space. Need "), "{text}");
            assert!(text.ends_with(" available"), "{text}");
            assert_eq!(nack_reason(&error), "not enough disk space");
        }

        // The reserve cannot even be added to the size.
        let error = check_disk_space(&target, u64::MAX).unwrap_err();
        assert!(matches!(error, AppError::Storage(_)), "{error:?}");
        assert_eq!(
            error.to_string(),
            "File size exceeds supported disk-space accounting"
        );
        assert_eq!(nack_reason(&error), "could not write file");
        std::fs::remove_dir_all(directory).unwrap();
    }
}
