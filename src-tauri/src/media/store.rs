//! The files the app writes for itself: Android send staging (and which
//! staged directories a send still needs), durable history copies, and
//! pasted media; and the release of history copies and voice notes once no
//! message shows them.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use crate::error::AppError;
use crate::logging::debug_on_err;
use crate::platform::paths::sanitize_file_name;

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

/// Stage picked bytes for a send. Android pickers hand out content:// URIs
/// that Rust cannot read, so the frontend uploads the bytes. Until its send
/// starts, a cleanup after another send must not delete the file.
pub(crate) async fn stage_for_send(
    cache_dir: &Path,
    name: &str,
    data: &[u8],
    staged: &StagedSends,
) -> Result<PathBuf, AppError> {
    let out_path = stage_send_file(cache_dir, name, data).await?;
    if let Some(parent) = out_path.parent()
        && let Ok(directory) = tokio::fs::canonicalize(parent).await
    {
        staged.mark_staged(directory);
    }
    Ok(out_path)
}

/// Save a durable local copy for message history previews. Android picker
/// URIs and cache files cannot be trusted after a process restart.
pub(crate) async fn save_history_copy(
    data_dir: PathBuf,
    name: &str,
    data: &[u8],
) -> Result<PathBuf, AppError> {
    let history_dir = history_directory(data_dir);
    tokio::fs::create_dir_all(&history_dir).await?;

    let out_path = history_dir.join(history_file_name(name));
    if let Err(error) = write_file(&out_path, data).await {
        debug_on_err(
            tokio::fs::remove_file(&out_path).await,
            "remove a history copy that was not written in full",
        );
        return Err(error.into());
    }
    Ok(out_path)
}

fn camera_directory(path: &Path) -> Option<&str> {
    let name = path.file_name()?.to_str()?;
    uuid::Uuid::parse_str(name.strip_prefix("camera-")?).ok()?;
    Some(name)
}

/// Each Android camera selection has a private directory so that its original
/// name can be used on the wire. Only prior runs' unsent copies can be stale.
#[cfg(any(target_os = "android", test))]
pub(crate) fn sweep_camera_drafts(
    directory: &Path,
    started: std::time::SystemTime,
    mut mentioned: impl FnMut(&str) -> bool,
) -> usize {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = camera_directory(&path) else {
            continue;
        };
        if entry.file_type().is_ok_and(|kind| kind.is_dir())
            && entry
                .metadata()
                .and_then(|m| m.modified())
                .is_ok_and(|time| time < started)
            && !mentioned(name)
            && std::fs::remove_dir_all(path).is_ok()
        {
            removed += 1;
        }
    }
    removed
}

/// Delete app-owned files that no message shows any more: only regular files
/// inside LanDrop's own media_history and voice-note folders, never anything
/// a path merely names (`..`, a link out of the folder) elsewhere.
pub(crate) async fn delete_history_copies(data_dir: PathBuf, paths: Vec<String>) {
    let mut roots = Vec::new();
    for directory in [
        crate::media::voice::voice_directory(&data_dir),
        history_directory(data_dir),
    ] {
        // A folder that was never created holds nothing to delete.
        if let Ok(root) = tokio::fs::canonicalize(&directory).await {
            roots.push(root);
        }
    }

    for path in paths {
        let candidate = PathBuf::from(path);
        let Ok(target) = tokio::fs::canonicalize(candidate).await else {
            continue;
        };
        if roots.iter().any(|root| target.starts_with(root)) && target.is_file() {
            debug_on_err(
                tokio::fs::remove_file(&target).await,
                "delete an app-owned attachment copy",
            );
            if let Some(dir) = target.parent()
                && camera_directory(dir).is_some()
                && roots.iter().any(|root| dir.parent() == Some(root))
            {
                debug_on_err(
                    tokio::fs::remove_dir(dir).await,
                    "remove an empty camera directory",
                );
            }
        }
    }
}

/// Remove Android send-cache staging directories.
///
/// With `paths`, only the staging directories holding those files are removed.
/// Without it, everything is removed except directories that a send still
/// needs: staged for a send that has not started, or in flight.
pub(crate) async fn cleanup_send_cache(
    cache_dir: &Path,
    paths: Option<&[String]>,
    staged: &StagedSends,
) {
    cleanup_send_cache_in(&cache_dir.join(SEND_CACHE_DIR), paths, staged).await;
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

/// Android send-cache staging directories that must not be deleted yet:
/// staged for a send that has not started (`awaiting`), or used by a send in
/// flight. Keys are canonical directory paths.
#[derive(Default)]
pub(crate) struct StagedSends {
    state: std::sync::Mutex<StagedState>,
}

#[derive(Default)]
struct StagedState {
    awaiting: HashSet<PathBuf>,
    in_flight: HashMap<PathBuf, usize>,
}

impl StagedSends {
    fn lock(&self) -> std::sync::MutexGuard<'_, StagedState> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// A file was staged in `dir` for a send that has not started yet.
    pub(crate) fn mark_staged(&self, dir: PathBuf) {
        self.lock().awaiting.insert(dir);
    }

    /// A send that reads from `dirs` starts; they stay protected until the
    /// returned guard is dropped.
    pub(crate) fn begin_send(&self, dirs: Vec<PathBuf>) -> StagedSendGuard<'_> {
        let mut state = self.lock();
        for dir in &dirs {
            state.awaiting.remove(dir);
            *state.in_flight.entry(dir.clone()).or_insert(0) += 1;
        }
        StagedSendGuard {
            registry: self,
            dirs,
        }
    }

    pub(crate) fn is_in_flight(&self, dir: &Path) -> bool {
        self.lock().in_flight.contains_key(dir)
    }

    pub(crate) fn is_awaiting(&self, dir: &Path) -> bool {
        self.lock().awaiting.contains(dir)
    }

    /// `dir` was deleted; drop any note that a send is still to come.
    pub(crate) fn forget(&self, dir: &Path) {
        self.lock().awaiting.remove(dir);
    }
}

/// Releases a send's staging directories when the send ends, however it ends.
pub(crate) struct StagedSendGuard<'a> {
    registry: &'a StagedSends,
    dirs: Vec<PathBuf>,
}

impl Drop for StagedSendGuard<'_> {
    fn drop(&mut self) {
        let mut state = self.registry.lock();
        for dir in &self.dirs {
            if let Some(count) = state.in_flight.get_mut(dir) {
                *count -= 1;
                if *count == 0 {
                    state.in_flight.remove(dir);
                }
            }
        }
    }
}

/// File extension for pasted media, by MIME type: the image and video types a
/// webview can paste, and common audio types. An unknown type is refused; it
/// is never saved under a misleading `.png` name. Without a type, the bytes
/// decide (image formats only).
fn clipboard_media_extension(mime: &str, bytes: &[u8]) -> Result<&'static str, AppError> {
    let essence = mime
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let extension = match essence.as_str() {
        "image/png" => "png",
        "image/apng" => "apng",
        "image/jpeg" | "image/jpg" | "image/pjpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" | "image/x-ms-bmp" => "bmp",
        "image/avif" => "avif",
        "image/heic" => "heic",
        "image/heif" => "heif",
        "image/tiff" => "tiff",
        "image/svg+xml" => "svg",
        "image/x-icon" | "image/vnd.microsoft.icon" => "ico",
        "video/mp4" => "mp4",
        "video/x-m4v" => "m4v",
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        "video/x-matroska" => "mkv",
        "video/ogg" => "ogv",
        "video/mpeg" => "mpg",
        "video/3gpp" => "3gp",
        "video/x-msvideo" => "avi",
        "audio/mp4" | "audio/x-m4a" => "m4a",
        "audio/webm" => "weba",
        "audio/ogg" => "ogg",
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/wav" | "audio/x-wav" | "audio/wave" => "wav",
        "audio/aac" => "aac",
        "audio/flac" | "audio/x-flac" => "flac",
        "" => {
            return image::guess_format(bytes)
                .ok()
                .and_then(|format| format.extensions_str().first().copied())
                .ok_or_else(|| {
                    AppError::unsupported("Pasted content has no media type and is not an image")
                });
        }
        _ => {
            return Err(AppError::unsupported(format!(
                "Unsupported clipboard media type: {essence}"
            )));
        }
    };
    Ok(extension)
}

/// Write pasted media bytes to a new, unpredictably named file in the app's
/// own cache directory (never shared /tmp, never a timestamp-only name).
pub(crate) async fn write_pasted_image(
    cache_dir: &std::path::Path,
    bytes: &[u8],
    mime: &str,
) -> Result<std::path::PathBuf, AppError> {
    let extension = clipboard_media_extension(mime, bytes)?;
    let directory = cache_dir.join("paste");
    tokio::fs::create_dir_all(&directory).await?;
    let path = directory.join(format!(
        "paste_{}.{extension}",
        uuid::Uuid::new_v4().simple(),
    ));
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .await?;
    let written = async {
        use tokio::io::AsyncWriteExt;
        file.write_all(bytes).await?;
        file.flush().await
    }
    .await;
    if let Err(error) = written {
        drop(file);
        crate::logging::debug_on_err(
            tokio::fs::remove_file(&path).await,
            "remove a pasted file that was not written in full",
        );
        return Err(error.into());
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::StagedSends;
    use std::path::PathBuf;

    #[test]
    fn camera_sweep_only_removes_unreferenced_private_drafts_from_earlier_runs() {
        use std::time::{Duration, SystemTime};
        let root = crate::test_support::created_test_directory("camera-drafts");
        let old = root.join(format!("camera-{}", uuid::Uuid::new_v4()));
        let kept = root.join(format!("camera-{}", uuid::Uuid::new_v4()));
        let other = root.join("camera-album");
        for dir in [&old, &kept, &other] {
            std::fs::create_dir(dir).unwrap();
            std::fs::write(dir.join("same.mp4"), b"original").unwrap();
        }
        assert_eq!(
            super::sweep_camera_drafts(&root, SystemTime::UNIX_EPOCH, |_| false),
            0
        );
        let later = SystemTime::now() + Duration::from_secs(60);
        assert_eq!(
            super::sweep_camera_drafts(&root, later, |name| root.join(name) == kept),
            1
        );
        assert!(!old.exists());
        assert!(kept.join("same.mp4").is_file());
        assert!(other.join("same.mp4").is_file());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn release_deletes_only_files_inside_the_history_and_voice_folders() {
        let data_dir = crate::test_support::created_test_directory("release");
        let history = super::history_directory(data_dir.clone());
        let voice = crate::media::voice::voice_directory(&data_dir);
        let elsewhere = data_dir.join("received");
        for directory in [&history, &voice, &elsewhere] {
            std::fs::create_dir_all(directory).unwrap();
        }
        let copy = history.join("a_photo.jpg");
        let note = voice.join("voice-note-1.m4a");
        let received = elsewhere.join("song.mp3");
        for file in [&copy, &note, &received] {
            std::fs::write(file, b"x").unwrap();
        }
        let sneaky = voice.join("..").join("received").join("song.mp3");
        let path = |p: &std::path::Path| p.to_string_lossy().into_owned();

        super::delete_history_copies(
            data_dir.clone(),
            vec![
                path(&copy),
                path(&note),
                path(&received),
                path(&sneaky),
                path(&voice),
                path(&voice.join("missing.m4a")),
            ],
        )
        .await;

        assert!(!copy.exists());
        assert!(!note.exists());
        assert!(received.exists(), "a file outside both folders was deleted");
        assert!(voice.is_dir(), "the folder itself is never deleted");
        std::fs::remove_dir_all(data_dir).unwrap();
    }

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
        let registry = super::StagedSends::default();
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
        let registry = super::StagedSends::default();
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
        let registry = super::StagedSends::default();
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

    #[test]
    fn staged_send_directories_are_protected_until_every_send_using_them_ends() {
        let registry = StagedSends::default();
        let dir = PathBuf::from("/cache/send_cache/a");
        registry.mark_staged(dir.clone());
        assert!(registry.is_awaiting(&dir) && !registry.is_in_flight(&dir));
        let first = registry.begin_send(vec![dir.clone()]);
        let second = registry.begin_send(vec![dir.clone()]);
        assert!(registry.is_in_flight(&dir) && !registry.is_awaiting(&dir));
        drop(first);
        assert!(
            registry.is_in_flight(&dir),
            "the second send still reads it"
        );
        drop(second);
        assert!(!registry.is_in_flight(&dir));
    }

    #[tokio::test]
    async fn pasted_images_get_unique_unpredictable_names_in_the_cache() {
        let cache = std::env::temp_dir().join(format!("landrop-paste-{}", uuid::Uuid::new_v4()));
        let first = super::write_pasted_image(&cache, b"one", "image/jpeg")
            .await
            .unwrap();
        let second = super::write_pasted_image(&cache, b"two", "image/jpeg")
            .await
            .unwrap();
        assert_ne!(first, second);
        assert!(first.starts_with(cache.join("paste")));
        assert_eq!(first.extension().and_then(|e| e.to_str()), Some("jpg"));
        let stem = first.file_stem().and_then(|s| s.to_str()).unwrap();
        assert_eq!(stem.len(), "paste_".len() + 32, "{stem}");
        assert_eq!(tokio::fs::read(&first).await.unwrap(), b"one");
        assert_eq!(tokio::fs::read(&second).await.unwrap(), b"two");
        tokio::fs::remove_dir_all(cache).await.unwrap();
    }

    #[tokio::test]
    async fn unsupported_paste_types_are_rejected_without_writing_a_file() {
        let cache = std::env::temp_dir().join(format!("landrop-paste-{}", uuid::Uuid::new_v4()));
        let error = super::write_pasted_image(&cache, b"<p>hi</p>", "text/html")
            .await
            .unwrap_err();
        assert!(matches!(error, crate::error::AppError::Unsupported(_)));
        assert_eq!(
            error.to_string(),
            "Unsupported clipboard media type: text/html"
        );
        assert!(!cache.join("paste").exists(), "nothing may be written");
    }

    #[test]
    fn pasted_media_is_named_by_its_mime_type() {
        let cases = [
            ("image/png", "png"),
            ("image/jpeg", "jpg"),
            (" IMAGE/JPG ", "jpg"),
            ("image/gif", "gif"),
            ("image/webp", "webp"),
            ("image/bmp", "bmp"),
            ("image/avif", "avif"),
            ("image/svg+xml", "svg"),
            ("video/mp4", "mp4"),
            ("video/webm", "webm"),
            ("video/quicktime", "mov"),
            ("video/x-matroska", "mkv"),
            ("video/ogg", "ogv"),
            ("audio/mp4", "m4a"),
            ("audio/webm", "weba"),
            ("audio/webm;codecs=opus", "weba"),
            ("audio/ogg", "ogg"),
            ("audio/mpeg", "mp3"),
            ("audio/wav", "wav"),
        ];
        for (mime, extension) in cases {
            assert_eq!(
                super::clipboard_media_extension(mime, b"").ok(),
                Some(extension),
                "{mime}"
            );
        }
        for unsupported in ["text/html", "application/pdf", "video/unknown-codec"] {
            let error = super::clipboard_media_extension(unsupported, b"x")
                .unwrap_err()
                .to_string();
            assert!(
                error.starts_with("Unsupported clipboard media type: "),
                "{error}"
            );
            assert!(error.contains(unsupported), "{error}");
        }
        // A caller that sends no type still gets an honest name, from the bytes.
        let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
        assert_eq!(super::clipboard_media_extension("", &png).ok(), Some("png"));
        assert!(super::clipboard_media_extension("", b"plain text").is_err());
    }
}
