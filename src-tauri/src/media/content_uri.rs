//! Android content URIs: the bytes behind a `content://` URI that the system
//! picker handed out. Nothing else is read here: not a `file://` URL and not
//! a path, so the webview cannot use this to read the app's own files (the
//! device id, settings, history). The fs plugin's `read_file` skips its scope
//! check for URLs, which is why the webview no longer has that permission.

use crate::error::AppError;

/// `uri` as a URL, if it is a `content://` URI naming a provider.
pub(crate) fn parse_content_uri(uri: &str) -> Result<tauri::Url, AppError> {
    let refuse = || AppError::invalid_input("Only content:// URIs can be read");
    let url = tauri::Url::parse(uri).map_err(|_| refuse())?;
    if url.scheme() != "content" || url.host_str().is_none_or(str::is_empty) {
        return Err(refuse());
    }
    Ok(url)
}

/// Every byte of the file behind a content URI.
#[cfg(target_os = "android")]
pub(crate) async fn read(app: &tauri::AppHandle, uri: &str) -> Result<Vec<u8>, AppError> {
    use tauri::Manager;
    use tauri_plugin_fs::{FilePath, FsExt};

    let url = parse_content_uri(uri)?;
    // Library access belongs to the native gallery. A WebView read must still
    // have an explicit grant for that individual URI from the system picker.
    app.state::<tauri::plugin::PluginHandle<tauri::Wry>>()
        .run_mobile_plugin_async::<serde_json::Value>(
            "checkPickedUri",
            serde_json::json!({ "uri": url.as_str() }),
        )
        .await
        .map_err(|_| AppError::invalid_input("Select this file again using Attach"))?;
    let app = app.clone();
    // The provider hands over a file descriptor; reading it blocks.
    tokio::task::spawn_blocking(move || app.fs().read(FilePath::Url(url)))
        .await?
        .map_err(|e| AppError::io("Failed to read the picked file", e))
}

/// Content URIs exist only on Android.
#[cfg(not(target_os = "android"))]
pub(crate) async fn read(_app: &tauri::AppHandle, uri: &str) -> Result<Vec<u8>, AppError> {
    parse_content_uri(uri)?;
    Err(AppError::unsupported("Content URIs exist only on Android"))
}

#[cfg(test)]
mod tests {
    use super::parse_content_uri;

    #[test]
    fn only_content_uris_with_a_provider_are_read() {
        for ok in [
            "content://com.android.providers.media.documents/document/image%3A1000",
            "content://media/external/images/media/42",
        ] {
            assert_eq!(parse_content_uri(ok).unwrap().as_str(), ok);
        }
        for refused in [
            // The hole this command closes: app-private files by URL or path.
            "file:///data/user/0/io.github.designer9999.landrop/device_id.txt",
            "/data/user/0/io.github.designer9999.landrop/device_id.txt",
            "device_id.txt",
            "asset://localhost/device_id.txt",
            "https://example.com/a.jpg",
            "content:///no-provider",
            "content:",
            "",
        ] {
            let error = parse_content_uri(refused).unwrap_err();
            assert_eq!(
                error.to_string(),
                "Only content:// URIs can be read",
                "{refused}"
            );
        }
    }
}
