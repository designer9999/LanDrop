//! Clipboard access: pasted images and copied file lists.

use std::borrow::Cow;
use tauri::ipc::{InvokeBody, Request};

use crate::error::AppError;

/// Largest raw body accepted by the byte-upload commands.
const MAX_UPLOAD_BYTES: usize = 512 * 1024 * 1024;

/// Bytes of a raw-body command. Desktop delivers `InvokeBody::Raw`; Android's
/// IPC has no raw bodies, so the same JS call arrives as a JSON number array.
pub(crate) fn request_bytes<'a>(request: &'a Request<'_>) -> Result<Cow<'a, [u8]>, AppError> {
    body_bytes(request.body(), MAX_UPLOAD_BYTES)
}

/// The limit is enforced on the length alone, before a raw body is touched or
/// a JSON array is converted, so an oversized body is never duplicated.
fn body_bytes(body: &InvokeBody, max_bytes: usize) -> Result<Cow<'_, [u8]>, AppError> {
    match body {
        InvokeBody::Raw(bytes) if bytes.len() > max_bytes => {
            Err(AppError::invalid_input("Request body is too large"))
        }
        InvokeBody::Raw(bytes) => Ok(Cow::Borrowed(bytes.as_slice())),
        InvokeBody::Json(serde_json::Value::Array(values)) if values.len() > max_bytes => {
            Err(AppError::invalid_input("Request body is too large"))
        }
        InvokeBody::Json(serde_json::Value::Array(values)) => values
            .iter()
            .map(|value| {
                value
                    .as_u64()
                    .and_then(|byte| u8::try_from(byte).ok())
                    .ok_or_else(|| AppError::invalid_input("Request body is not a byte array"))
            })
            .collect::<Result<Vec<u8>, AppError>>()
            .map(Cow::Owned),
        InvokeBody::Json(_) => Err(AppError::invalid_input("Expected a raw byte request body")),
    }
}

/// A request header as text (`None` when absent or not visible ASCII).
pub(crate) fn request_header(request: &Request<'_>, name: &str) -> Option<String> {
    request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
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
async fn write_pasted_image(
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

/// Raw request body = media bytes; header `x-mime` = their MIME type
/// (image, video or audio). An unsupported type is rejected.
#[tauri::command]
pub(crate) async fn save_clipboard_image(
    request: Request<'_>,
    app: tauri::AppHandle,
) -> Result<String, AppError> {
    use tauri::Manager;
    let bytes = request_bytes(&request)?;
    if bytes.is_empty() {
        return Err(AppError::invalid_input("Pasted image is empty"));
    }
    let mime = request_header(&request, "x-mime").unwrap_or_default();
    let cache_dir = app.path().app_cache_dir()?;
    let path = write_pasted_image(&cache_dir, &bytes, &mime).await?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub(crate) async fn get_clipboard_files() -> Result<Vec<String>, AppError> {
    // Clipboard access is synchronous on every platform (and shells out to
    // wl-paste/xclip/osascript on Linux/macOS) — run it off the async workers.
    tokio::task::spawn_blocking(get_clipboard_files_blocking).await?
}

fn get_clipboard_files_blocking() -> Result<Vec<String>, AppError> {
    #[cfg(target_os = "windows")]
    {
        use clipboard_win::{Clipboard, formats};
        let _clip = Clipboard::new_attempts(10).map_err(|e| AppError::platform(e.to_string()))?;
        let file_list = formats::FileList;
        let mut output = Vec::new();
        match clipboard_win::get::<Vec<String>, _>(file_list) {
            Ok(files) => {
                for file in files {
                    output.push(file);
                }
                Ok(output)
            }
            Err(_) => Ok(vec![]),
        }
    }
    #[cfg(target_os = "linux")]
    {
        Ok(linux_clipboard_files())
    }
    #[cfg(target_os = "macos")]
    {
        Ok(macos_clipboard_files())
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        Ok(vec![])
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn linux_clipboard_files() -> Vec<String> {
    // Try Wayland first via wl-paste, fall back to xclip on X11.
    // Both file managers (Nautilus, Dolphin etc.) put copied files in the
    // x-special/gnome-copied-files mime type as a list of file:// URIs.
    let try_clip = |cmd: &str, args: &[&str]| -> Option<String> {
        std::process::Command::new(cmd)
            .args(args)
            .output()
            .ok()
            .and_then(|o| {
                if o.status.success() {
                    String::from_utf8(o.stdout).ok()
                } else {
                    None
                }
            })
    };

    let raw = try_clip("wl-paste", &["--type", "x-special/gnome-copied-files"])
        .or_else(|| {
            try_clip(
                "xclip",
                &[
                    "-selection",
                    "clipboard",
                    "-t",
                    "x-special/gnome-copied-files",
                    "-o",
                ],
            )
        })
        // KDE Plasma uses its own MIME type
        .or_else(|| try_clip("wl-paste", &["--type", "application/x-kde-cutselection"]))
        .or_else(|| {
            try_clip(
                "xclip",
                &[
                    "-selection",
                    "clipboard",
                    "-t",
                    "application/x-kde-cutselection",
                    "-o",
                ],
            )
        })
        // Generic uri-list (works for most file managers)
        .or_else(|| try_clip("wl-paste", &["--type", "text/uri-list"]))
        .or_else(|| {
            try_clip(
                "xclip",
                &["-selection", "clipboard", "-t", "text/uri-list", "-o"],
            )
        });

    let Some(content) = raw else {
        return vec![];
    };

    // First line may be "copy" or "cut" — skip it. Keep file:// URIs only.
    content
        .lines()
        .filter(|l| l.starts_with("file://"))
        .filter_map(|l| {
            let path = l.trim_start_matches("file://");
            // URL-decode percent-encoded chars
            let decoded = urlencoding::decode(path).ok()?;
            Some(decoded.to_string())
        })
        .collect()
}

#[cfg(target_os = "macos")]
pub(crate) fn macos_clipboard_files() -> Vec<String> {
    // Read NSPasteboard via osascript — files copied in Finder appear as POSIX paths
    let output = std::process::Command::new("osascript")
        .args(["-e", "the clipboard as «class furl»"])
        .output();
    let Ok(out) = output else {
        return vec![];
    };
    if !out.status.success() {
        return vec![];
    }
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    // Output is "{«class furl»\"file:///path1\", «class furl»\"file:///path2\"}"
    text.split("file://")
        .skip(1)
        .filter_map(|s| s.split('"').next())
        .map(|s| {
            urlencoding::decode(s)
                .map(|c| c.to_string())
                .unwrap_or_else(|_| s.to_string())
        })
        .collect()
}

#[cfg(test)]
mod tests {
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

    #[test]
    fn oversized_bodies_are_rejected_before_they_are_copied_or_converted() {
        use std::borrow::Cow;
        use tauri::ipc::InvokeBody;

        // Raw body: accepted without a copy, refused by length alone.
        let raw = InvokeBody::Raw(vec![7; 16]);
        assert!(matches!(
            super::body_bytes(&raw, 16),
            Ok(Cow::Borrowed(bytes)) if bytes == [7; 16]
        ));
        assert_eq!(
            super::body_bytes(&raw, 15).unwrap_err().to_string(),
            "Request body is too large"
        );

        // JSON array (Android): the length is checked before any element is
        // converted, so an oversized body never reaches the conversion.
        let mut values = vec![serde_json::json!(1); 17];
        values[16] = serde_json::json!("not a byte");
        let oversized = InvokeBody::Json(serde_json::Value::Array(values));
        assert_eq!(
            super::body_bytes(&oversized, 16).unwrap_err().to_string(),
            "Request body is too large"
        );

        let json = InvokeBody::Json(serde_json::json!([0, 127, 255]));
        assert_eq!(
            super::body_bytes(&json, 16).unwrap().as_ref(),
            [0, 127, 255]
        );
        assert_eq!(
            super::body_bytes(&InvokeBody::Json(serde_json::json!([256])), 16)
                .unwrap_err()
                .to_string(),
            "Request body is not a byte array"
        );
        assert!(super::body_bytes(&InvokeBody::Json(serde_json::json!({"a": 1})), 16).is_err());
    }
}
