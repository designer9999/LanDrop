package io.github.designer9999.landrop

import java.io.File
import java.net.URLDecoder
import java.util.Locale

/**
 * Consulted only when the platform table has no entry for an extension. Older Android releases
 * do not know several of these (for example "weba" and "opus"), and an unknown type would open
 * as a generic file and be exported as application/octet-stream.
 */
internal val FALLBACK_MIME_TYPES: Map<String, String> = mapOf(
    // Audio, including the containers voice notes are recorded in.
    "m4a" to "audio/mp4",
    "weba" to "audio/webm",
    "ogg" to "audio/ogg",
    "opus" to "audio/ogg",
    "mp3" to "audio/mpeg",
    "wav" to "audio/wav",
    "aac" to "audio/aac",
    "flac" to "audio/flac",
    // Images.
    "jpg" to "image/jpeg",
    "jpeg" to "image/jpeg",
    "png" to "image/png",
    "gif" to "image/gif",
    "webp" to "image/webp",
    "bmp" to "image/bmp",
    // Video. "webm" stays video; audio-only WebM uses "weba".
    "mp4" to "video/mp4",
    "mkv" to "video/x-matroska",
    "avi" to "video/x-msvideo",
    "mov" to "video/quicktime",
    "webm" to "video/webm",
    // Documents.
    "pdf" to "application/pdf",
    "txt" to "text/plain",
    "zip" to "application/zip",
)

/**
 * MIME type for a file name, or null when neither the platform nor the fallback table knows the
 * extension. [platformLookup] receives the lower-case extension; in the app it is
 * `MimeTypeMap.getMimeTypeFromExtension`, which also decides how MediaStore names an export, so
 * the platform's answer wins whenever it has one.
 */
internal fun mimeTypeForName(fileName: String, platformLookup: (String) -> String?): String? {
    val extension = fileName.substringAfterLast('.', "").lowercase(Locale.ROOT)
    if (extension.isEmpty()) return null
    val platform = platformLookup(extension)?.trim().orEmpty()
    return platform.ifEmpty { FALLBACK_MIME_TYPES[extension] }
}

// Matches the "{uuid}_" prefix written by `history_file_name` in src-tauri/src/commands/storage.rs.
private val HISTORY_NAME_PREFIX =
    Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}_(?=.)")

/** The name the user gave a file whose history copy is stored as "{uuid}_{name}". */
internal fun historyDisplayName(storedName: String): String =
    storedName.replaceFirst(HISTORY_NAME_PREFIX, "")

/**
 * The name to show for [file] outside the app. Only history copies carry the UUID prefix; a
 * received file that happens to start with a UUID keeps its name.
 */
internal fun exportDisplayName(file: File, historyRoot: File): String {
    val insideHistory = file.canonicalPath.startsWith(historyRoot.canonicalPath + File.separator)
    return if (insideHistory) historyDisplayName(file.name) else file.name
}

/** A name for a content URI whose provider reports no display name. */
internal fun fallbackContentName(uri: String, mimeType: String, timestamp: Long): String {
    val decoded = try {
        URLDecoder.decode(uri, "UTF-8")
    } catch (e: IllegalArgumentException) {
        uri
    }
    return when {
        decoded.contains("image:") || mimeType.startsWith("image/") -> {
            val extension = when (mimeType) {
                "image/png" -> "png"
                "image/gif" -> "gif"
                "image/webp" -> "webp"
                else -> "jpg"
            }
            "IMG_$timestamp.$extension"
        }
        decoded.contains("video:") || mimeType.startsWith("video/") -> {
            val extension = when (mimeType) {
                "video/webm" -> "webm"
                "video/x-matroska" -> "mkv"
                else -> "mp4"
            }
            "VID_$timestamp.$extension"
        }
        else -> "file_$timestamp"
    }
}
