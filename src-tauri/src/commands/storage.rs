//! App-owned storage: Android send cache and durable media history copies.

use super::clipboard::{request_bytes, request_header};
use crate::error::AppError;
use crate::lan::{LanService, StagedSends};
use crate::logging::debug_on_err;
use crate::path_utils::sanitize_file_name;
use std::path::{Path, PathBuf};
use tauri::ipc::Request;

/// Directory under the app cache that holds one staging directory per file.
const SEND_CACHE_DIR: &str = "send_cache";

fn history_directory(data_dir: PathBuf) -> PathBuf {
    #[cfg(target_os = "android")]
    let data_dir = data_dir.join("files");
    data_dir.join("media_history")
}

fn history_file_name(name: &str) -> String {
    format!("{}_{}", uuid::Uuid::new_v4(), sanitize_file_name(name))
}

async fn stage_send_file(
    cache_dir: &std::path::Path,
    name: &str,
    data: &[u8],
) -> Result<PathBuf, AppError> {
    // Preserve the display name on the wire without collisions between picks.
    let directory = cache_dir
        .join(SEND_CACHE_DIR)
        .join(uuid::Uuid::new_v4().to_string());
    tokio::fs::create_dir_all(&directory).await?;
    let path = directory.join(sanitize_file_name(name));
    if let Err(error) = write_file(&path, data).await {
        debug_on_err(
            tokio::fs::remove_dir_all(&directory).await,
            "remove the staging directory of a failed write",
        );
        return Err(error.into());
    }
    Ok(path)
}

/// Write `data` in the runtime's chunks. `tokio::fs::write` would first copy
/// the whole borrowed body (up to the upload limit) for its blocking task.
async fn write_file(path: &Path, data: &[u8]) -> std::io::Result<()> {
    use tokio::io::AsyncWriteExt;
    let mut file = tokio::fs::File::create(path).await?;
    file.write_all(data).await?;
    file.flush().await
}

/// File name from the URL-encoded `x-file-name` header of a raw-body command.
fn request_file_name(request: &Request<'_>) -> String {
    request_header(request, "x-file-name")
        .and_then(|raw| urlencoding::decode(&raw).ok().map(|name| name.into_owned()))
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| "file".to_string())
}

/// Save raw bytes (from frontend file read) to a temp file for sending.
/// Used on Android where content:// URIs can't be read directly by Rust.
/// Raw request body = file bytes; header `x-file-name` = URL-encoded name.
#[tauri::command]
pub(crate) async fn save_temp_for_send(
    request: Request<'_>,
    app: tauri::AppHandle,
) -> Result<String, AppError> {
    use tauri::Manager;
    let name = request_file_name(&request);
    let data = request_bytes(&request)?;
    let cache_dir = app.path().app_cache_dir()?;
    let out_path = stage_send_file(&cache_dir, &name, &data).await?;
    // Until its send starts, a cleanup after another send must not delete it.
    if let Some(parent) = out_path.parent()
        && let Ok(directory) = tokio::fs::canonicalize(parent).await
    {
        app.state::<LanService>()
            .staged_sends()
            .mark_staged(directory);
    }
    Ok(out_path.to_string_lossy().to_string())
}

/// Save a durable local copy for message history previews.
/// Android picker URIs and cache files cannot be trusted after process restart.
/// Raw request body = file bytes; header `x-file-name` = URL-encoded name.
#[tauri::command]
pub(crate) async fn save_history_file(
    request: Request<'_>,
    app: tauri::AppHandle,
) -> Result<String, AppError> {
    use tauri::Manager;
    let name = request_file_name(&request);
    let data = request_bytes(&request)?;
    let data_dir = app.path().app_data_dir()?;
    let history_dir = history_directory(data_dir);
    tokio::fs::create_dir_all(&history_dir).await?;

    let out_path = history_dir.join(history_file_name(&name));
    if let Err(error) = write_file(&out_path, &data).await {
        debug_on_err(
            tokio::fs::remove_file(&out_path).await,
            "remove a history copy that was not written in full",
        );
        return Err(error.into());
    }
    Ok(out_path.to_string_lossy().to_string())
}

/// Delete only files created in LanDrop's own media_history folder.
#[tauri::command]
pub(crate) async fn delete_history_files(
    paths: Vec<String>,
    app: tauri::AppHandle,
) -> Result<(), AppError> {
    use tauri::Manager;
    let data_dir = app.path().app_data_dir()?;
    let history_dir = history_directory(data_dir);
    let history_root = tokio::fs::canonicalize(&history_dir)
        .await
        .unwrap_or(history_dir);

    for path in paths {
        let candidate = PathBuf::from(path);
        let Ok(target) = tokio::fs::canonicalize(candidate).await else {
            continue;
        };
        if target.starts_with(&history_root) && target.is_file() {
            debug_on_err(
                tokio::fs::remove_file(target).await,
                "delete a media history copy",
            );
        }
    }

    Ok(())
}

/// Remove Android send-cache staging directories.
///
/// With `paths`, only the staging directories holding those files are removed.
/// Without it, everything is removed except directories that a send still
/// needs: staged for a send that has not started, or in flight.
#[tauri::command]
pub(crate) async fn cleanup_send_cache(
    app: tauri::AppHandle,
    paths: Option<Vec<String>>,
) -> Result<(), AppError> {
    use tauri::Manager;
    let cache_dir = app.path().app_cache_dir()?;
    let service = app.state::<LanService>();
    cleanup_send_cache_in(
        &cache_dir.join(SEND_CACHE_DIR),
        paths.as_deref(),
        service.staged_sends(),
    )
    .await;
    Ok(())
}

/// The staging directory (a direct child of the canonical send-cache `root`)
/// that holds `path`. `None` for anything that is not inside the send cache.
async fn staging_directory(root: &Path, path: &Path) -> Option<PathBuf> {
    let directory = tokio::fs::canonicalize(path.parent()?).await.ok()?;
    (directory.parent() == Some(root)).then_some(directory)
}

async fn cleanup_send_cache_in(send_dir: &Path, paths: Option<&[String]>, staged: &StagedSends) {
    // Nothing was ever staged when the directory does not exist.
    let Ok(root) = tokio::fs::canonicalize(send_dir).await else {
        return;
    };
    let mut directories: Vec<PathBuf> = Vec::new();
    match paths {
        Some(paths) => {
            for path in paths {
                if let Some(directory) = staging_directory(&root, Path::new(path)).await
                    && !directories.contains(&directory)
                {
                    directories.push(directory);
                }
            }
        }
        None => {
            let Ok(mut entries) = tokio::fs::read_dir(&root).await else {
                return;
            };
            while let Ok(Some(entry)) = entries.next_entry().await {
                match entry.file_type().await {
                    Ok(kind) if kind.is_dir() => directories.push(root.join(entry.file_name())),
                    // Staging only ever creates directories here.
                    Ok(_) => {
                        debug_on_err(
                            tokio::fs::remove_file(entry.path()).await,
                            "remove a stray file from the send cache",
                        );
                    }
                    Err(_) => {}
                }
            }
        }
    }
    for directory in directories {
        // A send in flight always keeps its files. A sweep without paths also
        // spares files staged for a send that has not started yet.
        if staged.is_in_flight(&directory) || (paths.is_none() && staged.is_awaiting(&directory)) {
            continue;
        }
        debug_on_err(
            tokio::fs::remove_dir_all(&directory).await,
            "remove a send-cache staging directory",
        );
        staged.forget(&directory);
    }
}

/// Staged files cannot outlive the process that staged them: at startup no
/// send is in flight, so the whole send cache is stale.
pub(crate) fn clear_send_cache(cache_dir: &Path) {
    // Only Android stages sends; elsewhere the directory never exists.
    if let Err(error) = std::fs::remove_dir_all(cache_dir.join(SEND_CACHE_DIR))
        && error.kind() != std::io::ErrorKind::NotFound
    {
        tracing::warn!(%error, "the send cache was not emptied at startup");
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn history_names_are_unique_and_cannot_escape_the_history_directory() {
        let first = super::history_file_name("../../report.txt");
        let second = super::history_file_name("../../report.txt");
        assert_ne!(first, second);
        assert!(first.ends_with("_report.txt"));
        assert_eq!(std::path::Path::new(&first).components().count(), 1);
    }

    #[tokio::test]
    async fn same_name_documents_keep_distinct_bytes_and_safe_names() {
        let directory =
            std::env::temp_dir().join(format!("landrop-stage-test-{}", uuid::Uuid::new_v4()));
        let first = super::stage_send_file(&directory, "report.txt", b"first")
            .await
            .unwrap();
        let second = super::stage_send_file(&directory, "report.txt", b"second")
            .await
            .unwrap();
        assert_ne!(first, second);
        assert_eq!(first.file_name(), second.file_name());
        assert_eq!(tokio::fs::read(&first).await.unwrap(), b"first");
        assert_eq!(tokio::fs::read(&second).await.unwrap(), b"second");
        let hostile = super::stage_send_file(&directory, "../../outside.txt", b"safe")
            .await
            .unwrap();
        assert!(hostile.starts_with(directory.join("send_cache")));
        assert_eq!(
            hostile.parent().unwrap().parent().unwrap(),
            directory.join("send_cache")
        );
        tokio::fs::remove_dir_all(directory).await.unwrap();
    }

    /// Stage a file the way `save_temp_for_send` does and return its path.
    async fn staged(cache: &std::path::Path, name: &str) -> std::path::PathBuf {
        super::stage_send_file(cache, name, b"payload")
            .await
            .unwrap()
    }

    fn staging_dir(path: &std::path::Path) -> std::path::PathBuf {
        std::fs::canonicalize(path.parent().unwrap()).unwrap()
    }

    #[tokio::test]
    async fn cleanup_with_paths_removes_only_the_named_staging_directories() {
        let cache =
            std::env::temp_dir().join(format!("landrop-clean-test-{}", uuid::Uuid::new_v4()));
        let send_dir = cache.join("send_cache");
        let registry = crate::lan::StagedSends::default();
        let mine = staged(&cache, "mine.jpg").await;
        let other = staged(&cache, "other.jpg").await;
        let outside = cache.join("outside.txt");
        tokio::fs::write(&outside, b"keep").await.unwrap();

        let paths = [
            mine.to_string_lossy().into_owned(),
            // Not inside the send cache: must be ignored, never deleted.
            outside.to_string_lossy().into_owned(),
            send_dir
                .join("..")
                .join("outside.txt")
                .to_string_lossy()
                .into_owned(),
            // The cache root itself is not a staging directory.
            send_dir.to_string_lossy().into_owned(),
        ];
        super::cleanup_send_cache_in(&send_dir, Some(&paths), &registry).await;

        assert!(!mine.exists());
        assert!(!mine.parent().unwrap().exists(), "its directory goes too");
        assert!(other.exists(), "a concurrent send's file must survive");
        assert!(outside.exists());
        assert!(send_dir.exists());
        tokio::fs::remove_dir_all(cache).await.unwrap();
    }

    #[tokio::test]
    async fn cleanup_never_deletes_a_directory_an_in_flight_send_registered() {
        let cache =
            std::env::temp_dir().join(format!("landrop-clean-test-{}", uuid::Uuid::new_v4()));
        let send_dir = cache.join("send_cache");
        let registry = crate::lan::StagedSends::default();
        let finished = staged(&cache, "finished.jpg").await;
        let sending = staged(&cache, "sending.jpg").await;
        let in_flight = registry.begin_send(vec![staging_dir(&sending)]);

        // Old frontend: no paths. Everything goes except the in-flight send.
        super::cleanup_send_cache_in(&send_dir, None, &registry).await;
        assert!(!finished.exists());
        assert!(sending.exists(), "an in-flight send keeps its staged file");

        // Even when named explicitly, an in-flight directory is kept.
        let paths = [sending.to_string_lossy().into_owned()];
        super::cleanup_send_cache_in(&send_dir, Some(&paths), &registry).await;
        assert!(sending.exists());

        drop(in_flight);
        super::cleanup_send_cache_in(&send_dir, None, &registry).await;
        assert!(!sending.exists(), "released once the send has finished");
        tokio::fs::remove_dir_all(cache).await.unwrap();
    }

    #[tokio::test]
    async fn pathless_cleanup_keeps_files_staged_for_a_send_that_has_not_started() {
        let cache =
            std::env::temp_dir().join(format!("landrop-clean-test-{}", uuid::Uuid::new_v4()));
        let send_dir = cache.join("send_cache");
        let registry = crate::lan::StagedSends::default();
        let waiting = staged(&cache, "waiting.jpg").await;
        registry.mark_staged(staging_dir(&waiting));

        // Another send finishes and cleans up while this one is still preparing.
        super::cleanup_send_cache_in(&send_dir, None, &registry).await;
        assert!(waiting.exists());

        // Its own send starts, finishes, and then cleans up.
        drop(registry.begin_send(vec![staging_dir(&waiting)]));
        super::cleanup_send_cache_in(&send_dir, None, &registry).await;
        assert!(!waiting.exists());
        tokio::fs::remove_dir_all(cache).await.unwrap();
    }
}
