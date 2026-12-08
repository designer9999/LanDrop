//! File metadata, previews, and thumbnails.

use image::ImageEncoder;
use serde::Serialize;
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};

use crate::error::AppError;

/// Upper bound on bytes read for a text preview.
const PREVIEW_MAX_BYTES: usize = 256 * 1024;

const MIB: u64 = 1024 * 1024;

/// Decode limits for thumbnail generation. A thumbnail is at most 1024 px, so
/// the source only has to be decodable at all: a crafted 20k×20k PNG would
/// otherwise allocate ~1.6 GB before `thumbnail()`.
///
/// Longest side accepted, in pixels.
const THUMBNAIL_MAX_DIMENSION_PX: u32 = 8192;
/// Pixel budget: 8192×6144 (50 MP), the largest common phone photo. Larger
/// images get no thumbnail; the UI shows its placeholder and the file opens
/// as before.
const THUMBNAIL_MAX_PIXELS: u64 = 8192 * 6144;
/// Decoded bytes one image may need, and also the total for all thumbnail
/// decodes running at once: a 50 MP image as RGBA8 is 192 MiB, so one such
/// decode runs alone while ordinary 12 MP photos (35–46 MiB) run several at a
/// time. Before, each of an unbounded number of decodes could take 512 MiB.
const THUMBNAIL_MAX_ALLOC_BYTES: u64 = 256 * MIB;
/// One permit per MiB of decoded pixels in flight.
static THUMBNAIL_DECODES: tokio::sync::Semaphore =
    tokio::sync::Semaphore::const_new((THUMBNAIL_MAX_ALLOC_BYTES / MIB) as usize);

/// Thumbnails are regenerated on demand, so the cache only needs to cover
/// what is likely to be scrolled past again: a month, capped at 256 MiB.
const THUMBNAIL_CACHE_MAX_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const THUMBNAIL_CACHE_MAX_BYTES: u64 = 256 * MIB;
/// Pasted media is also what the sender's own conversation shows for a sent
/// paste, so it is kept longer: 90 days, capped at 1 GiB.
const PASTE_CACHE_MAX_AGE: Duration = Duration::from_secs(90 * 24 * 60 * 60);
const PASTE_CACHE_MAX_BYTES: u64 = 1024 * MIB;

#[derive(Serialize)]
pub(crate) struct FileInfo {
    pub(crate) name: String,
    /// Raw byte count — the frontend formats for display (fileSizeStr).
    pub(crate) size_bytes: u64,
    #[serde(rename = "type")]
    pub(crate) file_type: String,
    pub(crate) count: Option<usize>,
}

#[tauri::command]
pub(crate) async fn get_file_info(path: String) -> Result<FileInfo, AppError> {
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

const THUMBNAIL_DEFAULT_PX: u32 = 320;
const THUMBNAIL_MIN_PX: u32 = 64;
const THUMBNAIL_MAX_PX: u32 = 1024;
const THUMBNAIL_JPEG_QUALITY: u8 = 82;

/// Formats the bundled `image` features can decode for thumbnails.
const THUMBNAIL_EXTS: &[&str] = &[
    "jpg", "jpeg", "jpe", "jfif", "png", "gif", "webp", "bmp", "ico",
];
/// Formats the webview may display or play from the asset protocol.
const MEDIA_IMAGE_EXTS: &[&str] = &[
    "jpg", "jpeg", "jpe", "jfif", "png", "apng", "gif", "webp", "bmp", "ico", "avif",
];
const MEDIA_VIDEO_EXTS: &[&str] = &["mp4", "m4v", "webm", "mov", "ogv", "mkv"];

fn lowercase_extension(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase()
}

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
#[tauri::command]
pub(crate) async fn allow_media_paths(
    paths: Vec<String>,
    app: AppHandle,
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

/// Why no thumbnail is generated for a file.
#[derive(Debug, PartialEq, Eq)]
enum ThumbnailSkip {
    /// The header declares more pixels or bytes than the decode budget allows.
    TooLarge,
    /// Missing, not an image, or the header cannot be parsed.
    Unreadable,
}

/// Permits (1 MiB of decoded pixels each) a decode must hold, or `None` when
/// the image is over budget.
fn thumbnail_decode_permits(width: u32, height: u32, decoded_bytes: u64) -> Option<u32> {
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0
        || width > THUMBNAIL_MAX_DIMENSION_PX
        || height > THUMBNAIL_MAX_DIMENSION_PX
        || pixels > THUMBNAIL_MAX_PIXELS
        || decoded_bytes > THUMBNAIL_MAX_ALLOC_BYTES
    {
        return None;
    }
    Some(decode_permits_for(decoded_bytes))
}

/// Never more than the whole budget, so an admitted decode cannot wait forever.
fn decode_permits_for(decoded_bytes: u64) -> u32 {
    let permits = decoded_bytes
        .div_ceil(MIB)
        .clamp(1, THUMBNAIL_MAX_ALLOC_BYTES / MIB);
    u32::try_from(permits).unwrap_or(1)
}

/// Decoded size in bytes, read from the header alone.
fn probe_decoded_bytes(path: &Path) -> Result<u64, ThumbnailSkip> {
    let decoder = image::ImageReader::open(path)
        .and_then(image::ImageReader::with_guessed_format)
        .map_err(|_| ThumbnailSkip::Unreadable)?
        .into_decoder()
        .map_err(|_| ThumbnailSkip::Unreadable)?;
    let (width, height) = image::ImageDecoder::dimensions(&decoder);
    let decoded_bytes = image::ImageDecoder::total_bytes(&decoder);
    thumbnail_decode_permits(width, height, decoded_bytes)
        .map(|_| decoded_bytes)
        .ok_or(ThumbnailSkip::TooLarge)
}

/// FNV-1a, 64-bit. Fixed by its specification, unlike `DefaultHasher`, whose
/// output may change between Rust releases and would orphan the whole cache.
fn fnv1a64(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x0000_0100_0000_01b3)
    })
}

/// Cache file stem for one source at one size. Each field is length-prefixed
/// so that no two different inputs produce the same byte sequence.
fn thumbnail_cache_stem(canonical: &Path, len: u64, modified_nanos: u128, max_px: u32) -> String {
    let path = canonical.to_string_lossy();
    let mut key = Vec::with_capacity(path.len() + 60);
    for field in [
        path.as_bytes(),
        &len.to_le_bytes(),
        &modified_nanos.to_le_bytes(),
        &max_px.to_le_bytes(),
    ] {
        key.extend_from_slice(&(field.len() as u64).to_le_bytes());
        key.extend_from_slice(field);
    }
    format!("{:016x}-{max_px}", fnv1a64(&key))
}

/// A thumbnail that has to be generated.
struct ThumbnailJob {
    canonical: PathBuf,
    stem: String,
    decoded_bytes: u64,
}

enum ThumbnailLookup {
    Cached(PathBuf),
    Generate(ThumbnailJob),
    Unavailable,
}

fn existing_thumbnail(cache_dir: &Path, stem: &str) -> Option<PathBuf> {
    [format!("{stem}.jpg"), format!("{stem}.png")]
        .into_iter()
        .map(|cached| cache_dir.join(cached))
        .find(|path| path.is_file())
}

/// Find the cached thumbnail for `source`, or describe the decode needed to
/// make it. The cache key covers canonical path, size, modification time and
/// `max_px`, so an edited or replaced file gets a fresh thumbnail. Only the
/// image header is read here.
fn lookup_thumbnail(cache_dir: &Path, source: &Path, max_px: u32) -> ThumbnailLookup {
    if !THUMBNAIL_EXTS.contains(&lowercase_extension(source).as_str()) {
        return ThumbnailLookup::Unavailable;
    }
    let Ok(canonical) = std::fs::canonicalize(source) else {
        return ThumbnailLookup::Unavailable;
    };
    let Ok(metadata) = std::fs::metadata(&canonical) else {
        return ThumbnailLookup::Unavailable;
    };
    if !metadata.is_file() {
        return ThumbnailLookup::Unavailable;
    }
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |elapsed| elapsed.as_nanos());
    let stem = thumbnail_cache_stem(&canonical, metadata.len(), modified, max_px);
    if let Some(cached) = existing_thumbnail(cache_dir, &stem) {
        return ThumbnailLookup::Cached(cached);
    }
    match probe_decoded_bytes(&canonical) {
        Ok(decoded_bytes) => ThumbnailLookup::Generate(ThumbnailJob {
            canonical,
            stem,
            decoded_bytes,
        }),
        Err(_) => ThumbnailLookup::Unavailable,
    }
}

/// Encode `thumb` into `staging`, then move it to `output`. Writing under a
/// unique name first means a concurrent request never serves a half-written
/// file.
fn write_thumbnail(
    thumb: image::RgbaImage,
    transparent: bool,
    staging: &Path,
    output: &Path,
) -> image::ImageResult<()> {
    let mut writer = std::io::BufWriter::new(std::fs::File::create(staging)?);
    if transparent {
        image::codecs::png::PngEncoder::new(&mut writer).write_image(
            thumb.as_raw(),
            thumb.width(),
            thumb.height(),
            image::ExtendedColorType::Rgba8,
        )?;
    } else {
        let rgb = image::DynamicImage::ImageRgba8(thumb).to_rgb8();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut writer, THUMBNAIL_JPEG_QUALITY)
            .encode_image(&rgb)?;
    }
    writer.flush()?;
    // Close the file before it is renamed.
    drop(writer);
    std::fs::rename(staging, output)?;
    Ok(())
}

/// Decode `job` and write its thumbnail: JPEG for opaque images, PNG when
/// transparency must survive (icons, stickers, UI screenshots with alpha) so
/// they don't gain a white box in dark themes. Animated images use their
/// first frame. `None` for undecodable files.
fn generate_thumbnail(cache_dir: &Path, job: &ThumbnailJob, max_px: u32) -> Option<PathBuf> {
    // Another request may have produced it while this one waited its turn.
    if let Some(cached) = existing_thumbnail(cache_dir, &job.stem) {
        return Some(cached);
    }
    let stem = &job.stem;

    // Bound decoding of untrusted received images before `thumbnail()`.
    let mut reader = image::ImageReader::open(&job.canonical)
        .ok()?
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::no_limits();
    limits.max_image_width = Some(THUMBNAIL_MAX_DIMENSION_PX);
    limits.max_image_height = Some(THUMBNAIL_MAX_DIMENSION_PX);
    limits.max_alloc = Some(THUMBNAIL_MAX_ALLOC_BYTES);
    reader.limits(limits);
    let thumb = reader.decode().ok()?.thumbnail(max_px, max_px).to_rgba8();

    let transparent = thumb.pixels().any(|pixel| pixel.0[3] < 255);
    let output = cache_dir.join(format!(
        "{stem}.{}",
        if transparent { "png" } else { "jpg" }
    ));

    std::fs::create_dir_all(cache_dir).ok()?;
    let staging = cache_dir.join(format!(".{}.tmp", uuid::Uuid::new_v4()));
    if let Err(error) = write_thumbnail(thumb, transparent, &staging, &output) {
        tracing::debug!(%error, "thumbnail was not written");
        crate::logging::debug_on_err(
            std::fs::remove_file(&staging),
            "remove the staging file of a failed thumbnail",
        );
        // Another request may have produced the same thumbnail meanwhile.
        return output.is_file().then_some(output);
    }
    Some(output)
}

/// Path of a cached thumbnail for `source`, generating it on a miss. `None`
/// for non-images, undecodable files and images over the decode budget.
#[cfg(test)]
fn cached_thumbnail(cache_dir: &Path, source: &Path, max_px: u32) -> Option<PathBuf> {
    match lookup_thumbnail(cache_dir, source, max_px) {
        ThumbnailLookup::Cached(path) => Some(path),
        ThumbnailLookup::Generate(job) => generate_thumbnail(cache_dir, &job, max_px),
        ThumbnailLookup::Unavailable => None,
    }
}

/// Return the filesystem path of a cached JPEG/PNG thumbnail (allowed in the asset
/// protocol scope), or `None` for non-images and decode failures.
#[tauri::command]
pub(crate) async fn get_thumbnail(
    path: String,
    max_px: Option<u32>,
    app: AppHandle,
) -> Result<Option<String>, AppError> {
    let max_px = max_px
        .unwrap_or(THUMBNAIL_DEFAULT_PX)
        .clamp(THUMBNAIL_MIN_PX, THUMBNAIL_MAX_PX);
    let Ok(cache_dir) = app.path().app_cache_dir() else {
        return Ok(None);
    };
    let cache_dir = cache_dir.join("thumbnails");
    let lookup_dir = cache_dir.clone();
    let lookup = tokio::task::spawn_blocking(move || {
        lookup_thumbnail(&lookup_dir, Path::new(&path), max_px)
    })
    .await?;
    let thumbnail = match lookup {
        ThumbnailLookup::Cached(path) => Some(path),
        ThumbnailLookup::Unavailable => None,
        ThumbnailLookup::Generate(job) => {
            // Cache hits never wait; decodes share one memory budget. The
            // permits travel with the decode, so they are held until it has
            // really finished, even if this command is abandoned.
            let budget = THUMBNAIL_DECODES
                .acquire_many(decode_permits_for(job.decoded_bytes))
                .await
                .map_err(|e| AppError::internal(e.to_string()))?;
            tokio::task::spawn_blocking(move || {
                let _budget = budget;
                generate_thumbnail(&cache_dir, &job, max_px)
            })
            .await?
        }
    };
    Ok(thumbnail.and_then(|thumbnail| {
        app.asset_protocol_scope()
            .allow_file(&thumbnail)
            .ok()
            .map(|()| thumbnail.to_string_lossy().into_owned())
    }))
}

/// Remove cache files older than `max_age`, then the oldest remaining ones
/// until the directory holds at most `max_total_bytes`. Only regular files
/// directly inside `dir` are considered. Returns the number of files removed.
fn prune_cache_dir(dir: &Path, max_age: Duration, max_total_bytes: u64, now: SystemTime) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut removed = 0;
    let mut kept: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
        // `symlink_metadata`: a link is never followed out of the cache.
        let Ok(metadata) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        let modified = metadata.modified().unwrap_or(now);
        let expired = now.duration_since(modified).is_ok_and(|age| age > max_age);
        if expired {
            if std::fs::remove_file(&path).is_ok() {
                removed += 1;
            }
        } else {
            kept.push((modified, metadata.len(), path));
        }
    }
    let mut total: u64 = kept.iter().map(|(_, len, _)| len).sum();
    kept.sort();
    for (_, len, path) in kept {
        if total <= max_total_bytes {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            removed += 1;
            total -= len;
        }
    }
    removed
}

/// Startup maintenance for the two caches that nothing else ever empties.
/// Blocking filesystem work: run it off the async workers.
pub(crate) fn prune_media_caches(cache_dir: &Path) {
    let now = SystemTime::now();
    prune_cache_dir(
        &cache_dir.join("thumbnails"),
        THUMBNAIL_CACHE_MAX_AGE,
        THUMBNAIL_CACHE_MAX_BYTES,
        now,
    );
    prune_cache_dir(
        &cache_dir.join("paste"),
        PASTE_CACHE_MAX_AGE,
        PASTE_CACHE_MAX_BYTES,
        now,
    );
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

#[tauri::command]
pub(crate) async fn read_file_preview(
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
    use super::{
        MIB, PREVIEW_MAX_BYTES, ThumbnailSkip, cached_thumbnail, media_scope_path,
        probe_decoded_bytes, prune_cache_dir, read_text_preview, thumbnail_cache_stem,
        thumbnail_decode_permits,
    };
    use std::path::{Path, PathBuf};
    use std::time::{Duration, SystemTime};

    fn write_aged(path: &Path, bytes: usize, age: Duration, now: SystemTime) {
        std::fs::write(path, vec![0u8; bytes]).unwrap();
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(now - age)
            .unwrap();
    }

    #[test]
    fn oversized_images_are_refused_from_the_header_before_any_decode() {
        let directory = test_directory("thumb-probe");
        // Signature, IHDR (20000 x 20000, RGBA8) and the start of an IDAT
        // chunk: a 47-byte file that claims 1.6 GB of pixels.
        let bomb = directory.join("bomb.png");
        std::fs::write(
            &bomb,
            [
                137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 78, 32, 0, 0,
                78, 32, 8, 6, 0, 0, 0, 227, 112, 70, 57, 0, 0, 0, 2, 73, 68, 65, 84, 120, 156, 98,
                164, 145, 43,
            ],
        )
        .unwrap();
        assert_eq!(probe_decoded_bytes(&bomb), Err(ThumbnailSkip::TooLarge));
        assert!(cached_thumbnail(&directory.join("cache"), &bomb, 128).is_none());

        let small = directory.join("small.png");
        image::RgbaImage::from_pixel(40, 30, image::Rgba([1, 2, 3, 255]))
            .save(&small)
            .unwrap();
        assert_eq!(probe_decoded_bytes(&small), Ok(40 * 30 * 4));

        let fake = directory.join("fake.png");
        std::fs::write(&fake, b"not a png").unwrap();
        assert_eq!(probe_decoded_bytes(&fake), Err(ThumbnailSkip::Unreadable));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn decode_budget_admits_phone_photos_and_refuses_the_rest() {
        // 12 MP JPEG (RGB8): 35 MiB of pixels.
        assert_eq!(thumbnail_decode_permits(4000, 3000, 36_000_000), Some(35));
        // The largest common phone photo, 50 MP as RGBA8: 192 MiB.
        assert_eq!(
            thumbnail_decode_permits(8192, 6144, 8192 * 6144 * 4),
            Some(192)
        );
        // Tiny images still hold one permit.
        assert_eq!(thumbnail_decode_permits(16, 16, 1024), Some(1));
        // Over the pixel budget, a dimension limit, or the byte budget.
        assert_eq!(thumbnail_decode_permits(8192, 8192, 8192 * 8192 * 3), None);
        assert_eq!(thumbnail_decode_permits(9000, 100, 900_000), None);
        assert_eq!(thumbnail_decode_permits(100, 9000, 900_000), None);
        assert_eq!(
            thumbnail_decode_permits(8192, 6144, 8192 * 6144 * 8),
            None,
            "16-bit RGBA at 50 MP needs 384 MiB"
        );
        assert_eq!(thumbnail_decode_permits(0, 0, 0), None);
        // No admitted decode can ask for more than the whole budget.
        let largest = thumbnail_decode_permits(8192, 6144, super::THUMBNAIL_MAX_ALLOC_BYTES);
        assert_eq!(
            largest.map(u64::from),
            Some(super::THUMBNAIL_MAX_ALLOC_BYTES / MIB)
        );
    }

    #[test]
    fn thumbnail_cache_keys_are_stable_across_builds() {
        // FNV-1a test vectors: the hash is fixed by its specification.
        assert_eq!(super::fnv1a64(b""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(super::fnv1a64(b"a"), 0xaf63_dc4c_8601_ec8c);
        assert_eq!(super::fnv1a64(b"foobar"), 0x8594_4171_f739_67e8);
        // A pinned key: changing it orphans every cached thumbnail.
        let stem = thumbnail_cache_stem(
            Path::new("/photos/cat.jpg"),
            123_456,
            1_700_000_000_123_456_789,
            320,
        );
        assert_eq!(stem, "9fc4246321b77414-320");
        // Every input contributes.
        for other in [
            thumbnail_cache_stem(
                Path::new("/photos/dog.jpg"),
                123_456,
                1_700_000_000_123_456_789,
                320,
            ),
            thumbnail_cache_stem(
                Path::new("/photos/cat.jpg"),
                123_457,
                1_700_000_000_123_456_789,
                320,
            ),
            thumbnail_cache_stem(
                Path::new("/photos/cat.jpg"),
                123_456,
                1_700_000_000_123_456_790,
                320,
            ),
            thumbnail_cache_stem(
                Path::new("/photos/cat.jpg"),
                123_456,
                1_700_000_000_123_456_789,
                640,
            ),
        ] {
            assert_ne!(other, stem);
        }
    }

    #[test]
    fn cache_prune_removes_old_files_then_the_oldest_over_the_size_cap() {
        let directory = test_directory("prune");
        let now = SystemTime::now();
        let day = Duration::from_secs(24 * 60 * 60);
        write_aged(&directory.join("ancient.jpg"), 10, day * 40, now);
        write_aged(&directory.join("old.jpg"), 400, day * 3, now);
        write_aged(&directory.join("recent.jpg"), 400, day * 2, now);
        write_aged(&directory.join("new.png"), 400, day, now);
        // Not cache files: a directory (with content) is never touched.
        let nested = directory.join("nested");
        std::fs::create_dir_all(&nested).unwrap();
        write_aged(&nested.join("inner.jpg"), 10, day * 400, now);

        // Age bound only: the 40-day-old file goes.
        assert_eq!(prune_cache_dir(&directory, day * 30, u64::MAX, now), 1);
        assert!(!directory.join("ancient.jpg").exists());
        assert!(directory.join("old.jpg").exists());

        // Size bound: 1200 bytes over a 900-byte cap drops the oldest file only.
        assert_eq!(prune_cache_dir(&directory, day * 30, 900, now), 1);
        assert!(!directory.join("old.jpg").exists());
        assert!(directory.join("recent.jpg").exists());
        assert!(directory.join("new.png").exists());
        assert!(nested.join("inner.jpg").exists());

        // Within both bounds, and for a missing directory: nothing to do.
        assert_eq!(prune_cache_dir(&directory, day * 30, 900, now), 0);
        assert_eq!(prune_cache_dir(&directory.join("missing"), day, 0, now), 0);
        std::fs::remove_dir_all(directory).unwrap();
    }

    fn test_directory(label: &str) -> PathBuf {
        let directory =
            std::env::temp_dir().join(format!("landrop-fs-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn thumbnails_are_generated_once_and_keyed_by_size_and_content() {
        let directory = test_directory("thumb");
        let cache = directory.join("cache");
        let source = directory.join("photo.png");
        image::RgbaImage::from_pixel(400, 300, image::Rgba([10, 120, 200, 255]))
            .save(&source)
            .unwrap();

        let first = cached_thumbnail(&cache, &source, 128).expect("thumbnail");
        assert_eq!(first.extension().and_then(|e| e.to_str()), Some("jpg"));
        let decoded = image::open(&first).unwrap();
        assert!(decoded.width() <= 128 && decoded.height() <= 128);
        assert_eq!(decoded.width(), 128, "aspect ratio is preserved");

        // A cache hit must return the existing file without regenerating it.
        std::fs::write(&first, b"cached sentinel").unwrap();
        let second = cached_thumbnail(&cache, &source, 128).expect("cached thumbnail");
        assert_eq!(second, first);
        assert_eq!(std::fs::read(&second).unwrap(), b"cached sentinel");

        // Another size is a different cache entry.
        let larger = cached_thumbnail(&cache, &source, 256).expect("larger thumbnail");
        assert_ne!(larger, first);

        // Replacing the source (new size/mtime) invalidates the entry.
        image::RgbaImage::from_pixel(600, 200, image::Rgba([0, 0, 0, 255]))
            .save(&source)
            .unwrap();
        let replaced = cached_thumbnail(&cache, &source, 128).expect("fresh thumbnail");
        assert_ne!(replaced, first);
        assert_eq!(image::open(&replaced).unwrap().width(), 128);

        // Non-images and undecodable images yield no thumbnail.
        let text = directory.join("notes.txt");
        std::fs::write(&text, b"hello").unwrap();
        assert!(cached_thumbnail(&cache, &text, 128).is_none());
        let fake = directory.join("fake.png");
        std::fs::write(&fake, b"not a png").unwrap();
        assert!(cached_thumbnail(&cache, &fake, 128).is_none());
        assert!(cached_thumbnail(&cache, &directory.join("missing.png"), 128).is_none());

        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn transparent_images_keep_their_alpha_as_png_thumbnails() {
        let directory = test_directory("thumb-alpha");
        let cache = directory.join("cache");
        let source = directory.join("icon.png");
        image::RgbaImage::from_pixel(300, 300, image::Rgba([240, 80, 20, 0]))
            .save(&source)
            .unwrap();

        let thumb = cached_thumbnail(&cache, &source, 128).expect("thumbnail");
        assert_eq!(thumb.extension().and_then(|e| e.to_str()), Some("png"));
        let decoded = image::open(&thumb).unwrap().to_rgba8();
        assert_eq!(decoded.get_pixel(0, 0).0[3], 0, "transparency survives");
        assert_eq!(cached_thumbnail(&cache, &source, 128), Some(thumb));

        std::fs::remove_dir_all(directory).unwrap();
    }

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
