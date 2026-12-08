//! The asset-protocol allowlist: the exact local files the webview may load.

use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

use super::lowercase_extension;
use crate::error::AppError;

/// Formats the webview may display or play from the asset protocol. These are
/// the only lists: the frontend's copies (`src/lib/utils/file-utils.ts`) are
/// pinned to them by a test that reads this file.
const MEDIA_IMAGE_EXTS: &[&str] = &[
    "jpg", "jpeg", "jpe", "jfif", "png", "apng", "gif", "webp", "bmp", "ico", "avif",
];
const MEDIA_VIDEO_EXTS: &[&str] = &["mp4", "m4v", "webm", "mov", "ogv", "mkv"];
/// Audio, played inline. A recorded voice note is `m4a` (AAC), `weba` (Opus in
/// WebM: plain `webm` is video to every released LanDrop) or `ogg`.
const MEDIA_AUDIO_EXTS: &[&str] = &["m4a", "weba", "ogg", "opus", "mp3", "wav", "aac", "flac"];

/// Whether a file name has one of the audio extensions.
pub(crate) fn is_audio_name(name: &str) -> bool {
    MEDIA_AUDIO_EXTS.contains(&lowercase_extension(Path::new(name)).as_str())
}

fn is_media_extension(ext: &str) -> bool {
    [MEDIA_IMAGE_EXTS, MEDIA_VIDEO_EXTS, MEDIA_AUDIO_EXTS]
        .iter()
        .any(|list| list.contains(&ext))
}

/// The canonical path to add to the asset scope, if `path` is an existing
/// regular file (not a symlink, not a directory) with an image, video or
/// audio extension.
fn media_scope_path(path: &Path) -> Option<PathBuf> {
    if !is_media_extension(&lowercase_extension(path)) {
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
    use super::{is_audio_name, media_scope_path};
    use crate::test_support::created_test_directory as test_directory;

    #[test]
    fn only_existing_image_video_and_audio_files_enter_the_asset_scope() {
        let directory = test_directory("media");
        let photo = directory.join("photo.JPG");
        let clip = directory.join("clip.mp4");
        let voice = directory.join("voice-note.M4A");
        let doc = directory.join("doc.pdf");
        let folder = directory.join("album.png");
        std::fs::write(&photo, b"x").unwrap();
        std::fs::write(&clip, b"x").unwrap();
        std::fs::write(&voice, b"x").unwrap();
        std::fs::write(&doc, b"x").unwrap();
        std::fs::create_dir_all(&folder).unwrap();

        assert_eq!(
            media_scope_path(&photo),
            Some(std::fs::canonicalize(&photo).unwrap())
        );
        assert!(media_scope_path(&clip).is_some());
        assert!(media_scope_path(&voice).is_some());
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

    #[test]
    fn audio_is_recognised_by_extension_and_webm_stays_video() {
        for name in [
            "a.m4a", "b.WEBA", "c.ogg", "d.opus", "e.mp3", "f.wav", "g.aac", "h.flac",
        ] {
            assert!(is_audio_name(name), "{name}");
        }
        for name in ["clip.webm", "clip.mp4", "notes.txt", "m4a", "voice."] {
            assert!(!is_audio_name(name), "{name}");
        }
    }
}
