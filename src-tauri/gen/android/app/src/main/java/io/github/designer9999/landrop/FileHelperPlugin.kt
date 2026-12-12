package io.github.designer9999.landrop

import android.app.Activity
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Process
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.Settings
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.activity.result.ActivityResult
import androidx.annotation.RequiresApi
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.core.net.toUri
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import app.tauri.plugin.PluginManager
import io.github.designer9999.landrop.camera.CameraActivity
import io.github.designer9999.landrop.updates.AndroidUpdates
import io.github.designer9999.landrop.updates.UpdateDrafts
import org.json.JSONArray
import java.io.File
import java.io.IOException
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.BlockingQueue
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

internal fun authorizedAttachment(path: String, roots: List<File>): File {
    val file = File(path).canonicalFile
    require(file.isFile && file.canRead()) { "Attachment is not a readable file" }
    require(roots.any { root ->
        // java.nio.file.Path is API 26+, while this app also supports API 24/25.
        file.path.startsWith(root.canonicalPath + File.separator)
    }) { "File is outside LanDrop attachment storage" }
    return file
}

@InvokeArg
internal class PathArgs {
    lateinit var path: String
}

@InvokeArg
internal class UriArgs {
    lateinit var uri: String
}

@InvokeArg
internal class UpdateDraftArgs {
    lateinit var json: String
}

@InvokeArg
internal class ClearUpdateDraftArgs {
    var cancelled: Boolean = false
}

/**
 * Tauri creates one instance per process and keeps it in its PluginManager for as long as the
 * process lives, across every recreation of the activity. Nothing here may therefore be tied to
 * the activity passed to the constructor: the plugin keeps the application context, asks the
 * PluginManager for the live activity when it has to launch one, and never shuts its workers
 * down. (The Tauri base class still holds the constructor's activity for its own helpers, which
 * this plugin does not use.)
 */
@TauriPlugin
class FileHelperPlugin(activity: Activity) : Plugin(activity) {
    private val appContext: Context = activity.applicationContext

    // At most one export at a time. `awaitingPicker` is the same invoke while the pre-Android 10
    // save dialog is open, the only phase that depends on an activity.
    private val pendingExport = AtomicReference<Invoke?>(null)
    private val awaitingPicker = AtomicReference<Invoke?>(null)
    private val cameraPicker = AtomicReference<Invoke?>(null)

    // Idle threads exit after 30 seconds, so neither worker needs a shutdown. Exports can run
    // for minutes; provider queries get their own thread so that a send is never stuck behind one.
    private val exportWorker = worker(ArrayBlockingQueue(1))
    private val queryWorker = worker(LinkedBlockingQueue())

    private val updates = AndroidUpdates(appContext)
    private val updateDrafts = UpdateDrafts(appContext.filesDir, File(appContext.cacheDir, "paste")) {
        requireNotNull(appContext.contentResolver.openInputStream(pickedUri(it)))
    }
    private val updateWorker = worker(LinkedBlockingQueue())

    private fun updateTask(invoke: Invoke, run: () -> Unit) {
        updateWorker.execute {
            try {
                run()
            } catch (e: Exception) {
                invoke.reject(e.message ?: "Update failed")
            }
        }
    }

    @Command
    fun checkUpdate(invoke: Invoke) = updateTask(invoke) {
        try {
            invoke.resolve(updates.check())
        } catch (_: IOException) {
            invoke.reject("GitHub is unreachable. Check your connection and try again.")
        }
    }

    @Command
    fun downloadUpdate(invoke: Invoke) = updateTask(invoke) {
        updates.download()
        invoke.resolve()
    }

    @Command
    fun installUpdate(invoke: Invoke) = updateTask(invoke) { updates.install(invoke) }

    @Command
    fun saveUpdateDrafts(invoke: Invoke) = updateTask(invoke) {
        updateDrafts.save(invoke.parseArgs(UpdateDraftArgs::class.java).json)
        invoke.resolve()
    }

    @Command
    fun loadUpdateDrafts(invoke: Invoke) = updateTask(invoke) {
        invoke.resolve(JSObject().apply { updateDrafts.read()?.let { put("json", it) } })
    }

    @Command
    fun clearUpdateDrafts(invoke: Invoke) = updateTask(invoke) {
        updateDrafts.clear(invoke.parseArgs(ClearUpdateDraftArgs::class.java).cancelled)
        invoke.resolve()
    }

    @Command
    fun allowUpdates(invoke: Invoke) {
        if (Build.VERSION.SDK_INT < 26 || updates.allowed()) {
            invoke.resolve(JSObject().put("allowed", true))
            return
        }
        try {
            val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, "package:${appContext.packageName}".toUri())
            startActivityForResult(invoke, intent, "updatePermissionResult")
        } catch (e: Exception) {
            invoke.reject("Unable to open Android installation settings")
        }
    }

    @ActivityCallback
    fun updatePermissionResult(invoke: Invoke, @Suppress("UNUSED_PARAMETER") result: ActivityResult) {
        invoke.resolve(JSObject().put("allowed", updates.allowed()))
    }

    private val historyRoot: File
        get() = File(appContext.filesDir, "media_history")

    private fun attachment(path: String): File = authorizedAttachment(path, listOf(
        File(appContext.filesDir, "received"),
        historyRoot,
        File(appContext.filesDir, "voice"),
        File(appContext.cacheDir, "send_cache")
    ))

    private fun mimeType(name: String): String? =
        mimeTypeForName(name) { extension -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) }

    private fun exportMimeType(name: String): String = mimeType(name) ?: "application/octet-stream"

    override fun onDestroy(activity: AppCompatActivity) {
        // A recreated activity gets the save dialog's result redelivered, and a copy that is
        // already running does not need an activity at all. Only a dialog whose activity is
        // going away for good can no longer answer.
        if (activity.isFinishing) {
            cameraPicker.getAndSet(null)?.reject("Camera closed with LanDrop")
            awaitingPicker.getAndSet(null)?.let { invoke ->
                finishExport(invoke, null, "Save cancelled because LanDrop closed")
            }
        }
        super.onDestroy(activity)
    }

    @Command
    fun pickMedia(invoke: Invoke) {
        if (!cameraPicker.compareAndSet(null, invoke)) {
            invoke.reject("Camera is already open")
            return
        }
        try {
            val intent = Intent(appContext, CameraActivity::class.java)
            startActivityForResult(invoke, intent, "mediaResult")
        } catch (e: Exception) {
            cameraPicker.compareAndSet(invoke, null)
            invoke.reject("Unable to open camera: ${e.message}")
        }
    }

    @ActivityCallback
    fun mediaResult(invoke: Invoke, result: ActivityResult) {
        if (!cameraPicker.compareAndSet(invoke, null)) return
        val data = result.data?.takeIf { result.resultCode == Activity.RESULT_OK }
        val captures = data?.getStringArrayListExtra(CameraActivity.CAPTURES).orEmpty().toSet()
        val items = JSONArray()
        try {
            for (path in data?.getStringArrayListExtra(CameraActivity.PATHS).orEmpty()) {
                val file = authorizedAttachment(path, listOf(historyRoot))
                items.put(JSObject().apply {
                    put("path", file.path)
                    put("size", file.length())
                    put("captured", path in captures)
                })
            }
            invoke.resolve(JSObject().put("items", items))
        } catch (e: Exception) {
            invoke.reject("Unable to attach media: ${e.message}")
        }
    }

    // Only the system picker's explicit per-URI grant is accepted here. The optional
    // library permission must never turn read_content_uri into a general gallery API.
    private fun pickedUri(value: String): Uri {
        val uri = value.toUri()
        require(uri.scheme == ContentResolver.SCHEME_CONTENT) { "Not a content URI" }
        val grant = appContext.checkUriPermission(
            uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION
        )
        require(grant == PackageManager.PERMISSION_GRANTED) { "Select this file again using Attach" }
        return uri
    }

    /** Called only by the Rust command. No WebView grant. */
    @Command
    fun checkPickedUri(invoke: Invoke) {
        try {
            pickedUri(invoke.parseArgs(UriArgs::class.java).uri)
            invoke.resolve(JSObject())
        } catch (e: Exception) {
            invoke.reject(e.message)
        }
    }

    @Command
    fun openFile(invoke: Invoke) {
        try {
            val file = attachment(invoke.parseArgs(PathArgs::class.java).path)
            val name = exportDisplayName(file, historyRoot)
            val authority = "${appContext.packageName}.fileprovider"
            val uri = if (name == file.name) {
                FileProvider.getUriForFile(appContext, authority, file)
            } else {
                FileProvider.getUriForFile(appContext, authority, file, name)
            }

            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mimeType(name) ?: "*/*")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val launcher: Context = PluginManager.activity ?: appContext
            launcher.startActivity(intent)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Failed to open file: ${e.message}")
        }
    }

    @Command
    fun saveToDownloads(invoke: Invoke) {
        try {
            val source = attachment(invoke.parseArgs(PathArgs::class.java).path)
            if (!pendingExport.compareAndSet(null, invoke)) {
                invoke.reject("Another file is being saved; try again when it finishes")
                return
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                exportWorker.execute { exportToMediaStore(invoke, source) }
            } else {
                val name = exportDisplayName(source, historyRoot)
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = exportMimeType(name)
                    putExtra(Intent.EXTRA_TITLE, name)
                }
                awaitingPicker.set(invoke)
                startActivityForResult(invoke, intent, "saveDocumentResult")
            }
        } catch (e: Exception) {
            awaitingPicker.compareAndSet(invoke, null)
            pendingExport.compareAndSet(invoke, null)
            invoke.reject("Unable to save attachment: ${e.message}")
        }
    }

    @ActivityCallback
    fun saveDocumentResult(invoke: Invoke, result: ActivityResult) {
        awaitingPicker.compareAndSet(invoke, null)
        if (pendingExport.get() !== invoke) return
        val destination = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || destination == null) {
            finishExport(invoke, null, "Save cancelled")
            return
        }
        try {
            val source = attachment(invoke.parseArgs(PathArgs::class.java).path)
            exportWorker.execute {
                try {
                    copyAttachment(invoke, source, destination)
                    finishExport(invoke, destination.toString(), null)
                } catch (e: Exception) {
                    runCatching { DocumentsContract.deleteDocument(appContext.contentResolver, destination) }
                    finishExport(invoke, null, "Unable to save attachment: ${e.message}")
                }
            }
        } catch (e: Exception) {
            runCatching { DocumentsContract.deleteDocument(appContext.contentResolver, destination) }
            finishExport(invoke, null, "Unable to save attachment: ${e.message}")
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun exportToMediaStore(invoke: Invoke, source: File) {
        val resolver = appContext.contentResolver
        var destination: Uri? = null
        try {
            val name = exportDisplayName(source, historyRoot)
            val mime = exportMimeType(name)
            val image = mime.startsWith("image/")
            val collection = if (image) MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                else MediaStore.Downloads.EXTERNAL_CONTENT_URI
            val directory = if (image) Environment.DIRECTORY_PICTURES else Environment.DIRECTORY_DOWNLOADS
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, mime)
                put(MediaStore.MediaColumns.RELATIVE_PATH, "$directory/LanDrop")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = resolver.insert(collection, values)
                ?: throw IllegalStateException("Android could not create the saved file")
            destination = uri
            copyAttachment(invoke, source, uri)
            val published = resolver.update(uri, ContentValues().apply {
                put(MediaStore.MediaColumns.IS_PENDING, 0)
            }, null, null)
            check(published == 1) { "Android could not finish saving the file" }
            finishExport(invoke, uri.toString(), null)
        } catch (e: Exception) {
            destination?.let { uri -> runCatching { resolver.delete(uri, null, null) } }
            finishExport(invoke, null, "Unable to save attachment: ${e.message}")
        }
    }

    private fun copyAttachment(invoke: Invoke, source: File, destination: Uri) {
        // Bounded streaming runs on the export worker, never on the UI thread.
        source.inputStream().use { input ->
            appContext.contentResolver.openOutputStream(destination, "w")?.use { output ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    check(pendingExport.get() === invoke) { "Save cancelled" }
                    val read = input.read(buffer)
                    if (read < 0) break
                    output.write(buffer, 0, read)
                }
                output.flush()
            } ?: throw IllegalStateException("Android could not open the destination")
        }
    }

    private fun finishExport(invoke: Invoke, destination: String?, error: String?) {
        if (!pendingExport.compareAndSet(invoke, null)) return
        if (error != null) invoke.reject(error)
        else invoke.resolve(JSObject().apply { put("savedPath", destination) })
    }

    @Command
    fun getFileName(invoke: Invoke) {
        try {
            val uri = invoke.parseArgs(UriArgs::class.java).uri
            // Commands arrive on the UI thread, and a document provider (a cloud drive, say)
            // can take seconds to answer, so the lookup runs on a worker.
            queryWorker.execute { resolveFileName(invoke, uri) }
        } catch (e: Exception) {
            invoke.reject("Failed to get filename: ${e.message}")
        }
    }

    private fun resolveFileName(invoke: Invoke, uriString: String) {
        try {
            val uri = pickedUri(uriString)
            val resolver = appContext.contentResolver
            val mimeType = resolver.getType(uri) ?: ""
            var name = ""
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (index >= 0) {
                        cursor.getString(index)?.let { name = it }
                    }
                }
            }
            if (name.isEmpty()) {
                name = fallbackContentName(uriString, mimeType, System.currentTimeMillis())
            }

            invoke.resolve(JSObject().apply {
                put("name", name)
                put("mimeType", mimeType)
            })
        } catch (e: Exception) {
            invoke.reject("Failed to get filename: ${e.message}")
        }
    }

    private companion object {
        fun worker(queue: BlockingQueue<Runnable>) =
            ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS, queue).apply { allowCoreThreadTimeOut(true) }
    }
}
