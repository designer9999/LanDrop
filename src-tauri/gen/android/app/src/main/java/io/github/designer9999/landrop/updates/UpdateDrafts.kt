package io.github.designer9999.landrop.updates

import io.github.designer9999.landrop.authorizedAttachment
import io.github.designer9999.landrop.camera.MediaItem
import io.github.designer9999.landrop.camera.mediaName
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.util.UUID

/**
 * A one-use handoff across Android package replacement. Only the update worker
 * calls this. The manifest is outside all FileProvider roots. Existing private
 * recordings and camera files stay in place. Picker grants and cache files
 * can disappear on restart, so stream those into the same storage as captures.
 */
internal class UpdateDrafts(
    files: File,
    private val paste: File,
    private val openPicked: (String) -> InputStream
) {
    private val manifest = File(files, "update-drafts-v1.json")
    private val history = File(files, "media_history")
    private val roots = listOf(history, File(files, "voice"))
    private val copies = mutableListOf<File>()

    fun save(json: String) {
        check(!manifest.exists()) { "Reopen LanDrop to restore the previous update's drafts." }
        val temporary = File(manifest.parentFile, "${manifest.name}.tmp")
        try {
            val drafts = JSONObject(json)
            drafts.forEachFile(::preserve)
            FileOutputStream(temporary).use {
                it.write(drafts.toString().toByteArray())
                it.fd.sync()
            }
            check(temporary.renameTo(manifest))
        } catch (error: Exception) {
            temporary.delete()
            discardCopies()
            throw IllegalStateException("Couldn't save your drafts. Check storage and attachment access, then try again.", error)
        }
    }

    private fun JSONObject.forEachFile(action: (JSONObject) -> Unit) {
        for (key in keys()) {
            val items = getJSONObject(key).getJSONArray("files")
            for (i in 0 until items.length()) action(items.getJSONObject(i))
        }
    }

    private fun preserve(item: JSONObject) {
        val path = item.getString("path")
        val picked = path.startsWith("content://")
        val cached = !picked && File(path).parentFile == paste
        if (!picked && !cached) {
            authorizedAttachment(path, roots)
            return
        }
        val name = item.optJSONObject("info")?.optString("name").orEmpty()
        val leaf = mediaName(MediaItem(path, name.ifBlank { "attachment" }))
        val dir = File(history, "camera-${UUID.randomUUID()}")
        check(dir.mkdirs())
        copies += dir
        val file = File(dir, leaf)
        val input = if (picked) openPicked(path) else authorizedAttachment(path, listOf(paste)).inputStream()
        input.use { source ->
            FileOutputStream(file).use { output ->
                source.copyTo(output, 128 * 1024)
                output.fd.sync()
            }
        }
        item.put("path", file.path).put("mediaSource", "library")
    }

    fun read(): String? {
        if (!manifest.exists()) return null
        val json = manifest.readText()
        JSONObject(json).forEachFile { authorizedAttachment(it.getString("path"), roots) }
        return json
    }

    fun clear(cancelled: Boolean) {
        check(!manifest.exists() || manifest.delete()) { "Couldn't clear the update draft backup." }
        if (cancelled) discardCopies() else copies.clear()
    }

    private fun discardCopies() {
        copies.forEach { it.deleteRecursively() }
        copies.clear()
    }
}
