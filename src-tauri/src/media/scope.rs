//! The asset-protocol allowlist: the exact local files the webview may load.

use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

use super::lowercase_extension;
use crate::error::AppError;

/// Formats the webview may display or play from the asset protocol.
const MEDIA_IMAGE_EXTS: &[&str] = &[
    "jpg", "jpeg", "jpe", "jfif", "png", "apng", "gif", "webp", "bmp", "ico", "avif",
];
const MEDIA_VIDEO_EXTS: &[&str] = &["mp4", "m4v", "webm", "mov", "ogv", "mkv"];

/// The canonical path to add to the asset scope, if `path` is an existing
/// regular file (not a symlink, not a directory) with an image/video extension.
fn media_scope_path(path: &Path) -> Option<PathBuf> {
    let ext = lowercase_extension(path);
    if !MEDIA_IMAGE_EXTS.contains(&ext.as_str()) && !MEDIA_VIDEO_EXTS.contains(&ext.as_str()) {
        return None;
    }
    if !std::fs::symlink_metadata(path).ok()?.is_file() {
        return None;
    }
    std::fs::canonicalize(path).ok()
}

/// Make exact media files readable through the asset protocol
/// (`convertFileSrc`). The static scope is empty; only files passed here, and
/// generated thumbnails, become reachable. Returns the input paths allowed.
pub(crate) async fn allow_media_paths(
    app: &AppHandle,
    paths: Vec<String>,
) -> Result<Vec<String>, AppError> {
    let checked = tokio::task::spawn_blocking(move || {
        paths
            .into_iter()
            .filter_map(|path| media_scope_path(Path::new(&path)).map(|scoped| (path, scoped)))
            .collect::<Vec<_>>()
    })
    .await?;
    let scope = app.asset_protocol_scope();
    Ok(checked
        .into_iter()
        .filter(|(_, scoped)| scope.allow_file(scoped).is_ok())
        .map(|(path, _)| path)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::media_scope_path;
    use crate::test_support::created_test_directory as test_directory;

    #[test]
    fn only_existing_image_and_video_files_enter_the_asset_scope() {
        let directory = test_directory("media");
        let photo = directory.join("photo.JPG");
        let clip = directory.join("clip.mp4");
        let doc = directory.join("doc.pdf");
        let folder = directory.join("album.png");
        std::fs::write(&photo, b"x").unwrap();
        std::fs::write(&clip, b"x").unwrap();
        std::fs::write(&doc, b"x").unwrap();
        std::fs::create_dir_all(&folder).unwrap();

        assert_eq!(
            media_scope_path(&photo),
            Some(std::fs::canonicalize(&photo).unwrap())
        );
        assert!(media_scope_path(&clip).is_some());
        assert!(media_scope_path(&doc).is_none());
        assert!(
            media_scope_path(&folder).is_none(),
            "directories are never added"
        );
        assert!(media_scope_path(&directory.join("missing.webp")).is_none());

        #[cfg(unix)]
        {
            let link = directory.join("link.png");
            std::os::unix::fs::symlink(&photo, &link).unwrap();
            assert!(media_scope_path(&link).is_none());
        }

        std::fs::remove_dir_all(directory).unwrap();
    }
}
