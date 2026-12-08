//! Raw-body commands: the bytes and headers of a Tauri IPC request.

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

/// Bytes of a raw-body command whose own limit is below the upload limit,
/// refused by length before an Android byte array is converted.
pub(crate) fn request_bytes_up_to<'a>(
    request: &'a Request<'_>,
    max_bytes: usize,
) -> Result<Cow<'a, [u8]>, AppError> {
    body_bytes(request.body(), max_bytes.min(MAX_UPLOAD_BYTES))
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

/// File name from the URL-encoded `x-file-name` header of a raw-body command.
pub(crate) fn request_file_name(request: &Request<'_>) -> String {
    request_header(request, "x-file-name")
        .and_then(|raw| urlencoding::decode(&raw).ok().map(|name| name.into_owned()))
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| "file".to_string())
}

#[cfg(test)]
mod tests {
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
