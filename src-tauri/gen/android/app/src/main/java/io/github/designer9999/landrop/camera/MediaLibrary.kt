package io.github.designer9999.landrop.camera

import android.content.ContentResolver
import android.content.ContentUris
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.MediaStore.Files.FileColumns
import android.provider.MediaStore.MediaColumns
import android.provider.OpenableColumns
import io.github.designer9999.landrop.fallbackContentName
import kotlinx.coroutines.ensureActive
import java.io.File
import java.util.Locale
import java.util.UUID
import kotlin.coroutines.coroutineContext

internal data class MediaItem(
    val uri: String,
    val name: String,
    val video: Boolean = false,
    val durationMs: Long = 0,
    val folder: String? = null,
    val folderName: String? = null,
    val favorite: Boolean = false,
    val capture: File? = null
)

internal data class Album(val id: String, val title: String, val items: List<MediaItem>)

internal fun albumsFor(items: List<MediaItem>): List<Album> = buildList {
    add(Album("recent", "Recents", items))
    fun category(id: String, title: String, filter: (MediaItem) -> Boolean) {
        val matches = items.filter(filter)
        if (matches.isNotEmpty()) add(Album(id, title, matches))
    }
    category("favorites", "Favorites") { it.favorite }
    category("videos", "Videos") { it.video }
    category("photos", "Photos") { !it.video }
    items.filter { it.folder != null && !it.folderName.isNullOrBlank() }
        .groupBy { it.folder }
        .forEach { (id, files) -> add(Album("folder-$id", files.first().folderName!!, files)) }
}

internal fun mediaTime(ms: Long): String {
    val seconds = ms.coerceAtLeast(0) / 1000
    return if (seconds >= 3600) {
        String.format(Locale.ROOT, "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
    } else String.format(Locale.ROOT, "%d:%02d", seconds / 60, seconds % 60)
}

/** Read only metadata. Grid cells request a bounded thumbnail when they come on screen. */
internal suspend fun ContentResolver.recentMedia(): List<MediaItem> {
    val columns = mutableListOf(
        FileColumns._ID, FileColumns.MEDIA_TYPE, MediaColumns.DISPLAY_NAME,
        MediaStore.Video.VideoColumns.DURATION, MediaStore.Images.ImageColumns.BUCKET_ID,
        MediaStore.Images.ImageColumns.BUCKET_DISPLAY_NAME
    )
    if (Build.VERSION.SDK_INT >= 30) columns.add(MediaColumns.IS_FAVORITE)
    val filter = buildString {
        append("${FileColumns.MEDIA_TYPE} IN (${FileColumns.MEDIA_TYPE_IMAGE},${FileColumns.MEDIA_TYPE_VIDEO})")
        append(" AND ${MediaColumns.SIZE} > 0")
        if (Build.VERSION.SDK_INT >= 29) append(" AND ${MediaColumns.IS_PENDING} = 0")
        if (Build.VERSION.SDK_INT >= 30) append(" AND ${MediaColumns.IS_TRASHED} = 0")
    }
    val result = mutableListOf<MediaItem>()
    val order = "${MediaColumns.DATE_ADDED} DESC, ${FileColumns._ID} DESC"
    val rows = query(MediaStore.Files.getContentUri("external"), columns.toTypedArray(), filter, null, order)
        ?: error("Gallery unavailable")
    rows.use {
        while (it.moveToNext()) {
            coroutineContext.ensureActive()
            val video = it.getInt(1) == FileColumns.MEDIA_TYPE_VIDEO
            val collection = if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
            val uri = ContentUris.withAppendedId(collection, it.getLong(0))
            result += MediaItem(
                uri.toString(), it.getString(2) ?: continue, video, it.getLong(3),
                it.getString(4), it.getString(5), it.columnCount > 6 && it.getInt(6) != 0
            )
        }
    }
    return result
}

/** The system photo picker works even with no broad library permission. */
internal fun ContentResolver.pickedMedia(uri: Uri): MediaItem {
    require(uri.scheme == ContentResolver.SCHEME_CONTENT)
    val mime = getType(uri).orEmpty()
    val video = mime.startsWith("video/")
    require(video || mime.startsWith("image/"))
    val name = query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
        if (it.moveToFirst()) it.getString(0) else null
    } ?: fallbackContentName(uri.toString(), mime, System.currentTimeMillis())
    return MediaItem(uri.toString(), name, video)
}

// Camera files stay private. An untrusted provider's display name is one leaf, never a path.
internal fun mediaName(item: MediaItem): String {
    val leaf = item.name.substringAfterLast('/').substringAfterLast('\\')
        .replace(Regex("[\\p{Cntrl}\\u061C\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069]"), "_")
        .trim().trimEnd('.')
    if (leaf.isNotEmpty() && leaf.toByteArray().size <= 255) return leaf
    val extension = leaf.substringAfterLast('.', "").takeIf { it.matches(Regex("[A-Za-z0-9]{1,10}")) }
    return "media.${extension ?: if (item.video) "mp4" else "jpg"}"
}

/**
 * Stream only confirmed items to private files. Reuse that same file for preview, transfer,
 * retry and history. Roll back the whole batch on cancellation or an unreadable item.
 */
internal suspend fun importSelection(
    root: File,
    items: List<MediaItem>,
    open: (MediaItem) -> java.io.InputStream,
    progress: (Int) -> Unit
): List<File> {
    val dirs = mutableListOf<File>()
    try {
        return items.mapIndexed { index, item ->
            coroutineContext.ensureActive()
            progress(index + 1)
            val dir = File(root, "camera-${UUID.randomUUID()}")
            check(dir.mkdirs()) { "Could not create media folder" }
            dirs += dir
            val file = File(dir, mediaName(item))
            open(item).use { input ->
                file.outputStream().buffered().use { output ->
                    val buffer = ByteArray(128 * 1024)
                    while (true) {
                        coroutineContext.ensureActive()
                        val count = input.read(buffer)
                        if (count < 0) break
                        output.write(buffer, 0, count)
                    }
                }
            }
            check(file.length() > 0L) { "Empty media file" }
            file
        }
    } catch (error: Exception) {
        dirs.forEach { it.deleteRecursively() }
        throw error
    }
}
