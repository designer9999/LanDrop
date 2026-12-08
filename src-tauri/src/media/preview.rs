//! What a file is: its name, size and type, and the first lines of text.

use serde::Serialize;
use std::io::{BufRead, Read};
use std::path::Path;

use crate::error::AppError;

/// Upper bound on bytes read for a text preview.
const PREVIEW_MAX_BYTES: usize = 256 * 1024;

#[derive(Serialize)]
pub(crate) struct FileInfo {
    pub(crate) name: String,
    /// Raw byte count — the frontend formats for display (fileSizeStr).
    pub(crate) size_bytes: u64,
    #[serde(rename = "type")]
    pub(crate) file_type: String,
    pub(crate) count: Option<usize>,
}

/// Name, size and type of a file, or of a folder and everything in it.
pub(crate) async fn file_info(path: String) -> Result<FileInfo, AppError> {
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&path);

        if p.is_dir() {
            let mut count = 0usize;
            let mut total_size = 0u64;
            for entry in walkdir::WalkDir::new(p).into_iter().filter_map(|e| e.ok()) {
                if entry.file_type().is_file() {
                    count += 1;
                    total_size += entry.metadata().map(|m| m.len()).unwrap_or(0);
                }
            }
            Ok(FileInfo {
                name: p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("folder")
                    .to_string(),
                size_bytes: total_size,
                file_type: "folder".to_string(),
                count: Some(count),
            })
        } else {
            let meta = std::fs::metadata(p)?;
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            Ok(FileInfo {
                name: p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("file")
                    .to_string(),
                size_bytes: meta.len(),
                file_type: format!(".{}", ext),
                count: None,
            })
        }
    })
    .await?
}

#[derive(Serialize)]
pub(crate) struct FilePreview {
    pub(crate) name: String,
    /// Raw byte count — the frontend formats for display (fileSizeStr).
    pub(crate) size_bytes: u64,
    pub(crate) extension: String,
    pub(crate) content: Option<String>,
    pub(crate) line_count: usize,
    pub(crate) truncated: bool,
}

/// Name, size and extension of a file and, for text, its first lines.
pub(crate) async fn read_preview(
    path: String,
    max_lines: Option<usize>,
) -> Result<FilePreview, AppError> {
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&path);
        if !p.exists() || !p.is_file() {
            return Err(AppError::invalid_input("File not found"));
        }

        let meta = std::fs::metadata(p)?;
        let name = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string();
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        let size_bytes = meta.len();
        let max = max_lines.unwrap_or(200);

        let text_exts = [
            "txt",
            "md",
            "html",
            "htm",
            "css",
            "js",
            "ts",
            "jsx",
            "tsx",
            "json",
            "xml",
            "yaml",
            "yml",
            "toml",
            "ini",
            "cfg",
            "conf",
            "log",
            "csv",
            "py",
            "rs",
            "go",
            "java",
            "c",
            "cpp",
            "h",
            "hpp",
            "cs",
            "rb",
            "php",
            "sh",
            "bash",
            "zsh",
            "bat",
            "ps1",
            "sql",
            "svelte",
            "vue",
            "env",
            "gitignore",
            "dockerfile",
            "makefile",
        ];

        let is_text = text_exts.contains(&ext.as_str()) || meta.len() < 64 * 1024;
        let preview = if is_text {
            read_text_preview(p, max)
        } else {
            None
        };

        Ok(match preview {
            Some((content, line_count, truncated)) => FilePreview {
                name,
                size_bytes,
                extension: ext,
                content: Some(content),
                line_count,
                truncated,
            },
            None => FilePreview {
                name,
                size_bytes,
                extension: ext,
                content: None,
                line_count: 0,
                truncated: false,
            },
        })
    })
    .await?
}

/// Read at most `PREVIEW_MAX_BYTES` and `max_lines` lines of UTF-8 text.
/// Returns `(content, lines in content, truncated)`; `None` if not UTF-8.
/// `truncated` means the file continues past the preview.
fn read_text_preview(path: &Path, max_lines: usize) -> Option<(String, usize, bool)> {
    let file = std::fs::File::open(path).ok()?;
    // One extra byte distinguishes "exactly at the cap" from "more follows".
    let mut reader = std::io::BufReader::new(file.take(PREVIEW_MAX_BYTES as u64 + 1));
    let mut bytes = Vec::new();
    let mut line = Vec::new();
    let mut lines = 0usize;
    let mut truncated = false;
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line).ok()? == 0 {
            break;
        }
        if lines == max_lines {
            truncated = true;
            break;
        }
        let room = PREVIEW_MAX_BYTES - bytes.len();
        if line.len() > room {
            line.truncate(room);
            bytes.extend_from_slice(&line);
            truncated = true;
            break;
        }
        bytes.extend_from_slice(&line);
        lines += 1;
    }

    let text = match String::from_utf8(bytes) {
        Ok(text) => text,
        // The byte cap may split a multi-byte character; drop only that tail.
        Err(error) if truncated && error.utf8_error().error_len().is_none() => {
            let valid = error.utf8_error().valid_up_to();
            let mut bytes = error.into_bytes();
            bytes.truncate(valid);
            String::from_utf8(bytes).ok()?
        }
        Err(_) => return None,
    };
    let preview_lines: Vec<&str> = text.lines().collect();
    Some((preview_lines.join("\n"), preview_lines.len(), truncated))
}

#[cfg(test)]
mod tests {
    use super::{PREVIEW_MAX_BYTES, read_text_preview};
    use crate::test_support::created_test_directory as test_directory;

    #[test]
    fn preview_reads_at_most_the_line_and_byte_caps() {
        let directory = test_directory("preview");

        let many_lines = directory.join("lines.txt");
        let body: String = (0..300).map(|i| format!("line {i}\r\n")).collect();
        std::fs::write(&many_lines, body).unwrap();
        let (content, lines, truncated) = read_text_preview(&many_lines, 200).unwrap();
        assert_eq!(lines, 200);
        assert!(truncated);
        assert!(content.starts_with("line 0\nline 1\n"));
        assert!(content.ends_with("line 199"));

        let short = directory.join("short.txt");
        std::fs::write(&short, "one\ntwo\n").unwrap();
        assert_eq!(
            read_text_preview(&short, 200).unwrap(),
            ("one\ntwo".to_string(), 2, false)
        );

        // One huge line: capped at 256 KiB, cut at a character boundary.
        let huge = directory.join("huge.txt");
        let text = format!("a{}", "é".repeat(150_000));
        std::fs::write(&huge, &text).unwrap();
        let (content, lines, truncated) = read_text_preview(&huge, 200).unwrap();
        assert!(truncated);
        assert_eq!(lines, 1);
        assert_eq!(content.len(), PREVIEW_MAX_BYTES - 1);

        // Exactly at the cap is complete, not truncated.
        let exact = directory.join("exact.txt");
        std::fs::write(&exact, "x".repeat(PREVIEW_MAX_BYTES)).unwrap();
        let (content, _, truncated) = read_text_preview(&exact, 200).unwrap();
        assert_eq!(content.len(), PREVIEW_MAX_BYTES);
        assert!(!truncated);

        let binary = directory.join("blob.bin");
        std::fs::write(&binary, [0xff, 0xfe, 0x00, 0x80]).unwrap();
        assert!(read_text_preview(&binary, 200).is_none());

        std::fs::remove_dir_all(directory).unwrap();
    }
}
