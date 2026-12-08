//! Media and the files the app keeps: what the webview may load,
//! thumbnails, file previews, the app's own copies, voice notes, Android
//! content URIs.

pub(crate) mod content_uri;
pub(crate) mod preview;
pub(crate) mod scope;
pub(crate) mod store;
pub(crate) mod thumbnails;
pub(crate) mod voice;

use std::path::Path;

fn lowercase_extension(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase()
}
