package io.github.designer9999.landrop.camera

import android.Manifest.permission
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.*
import androidx.core.net.toUri
import androidx.lifecycle.lifecycleScope
import coil.ImageLoader
import coil.decode.VideoFrameDecoder
import coil.request.CachePolicy
import kotlinx.coroutines.*
import java.io.File

/** Private, foreground-only picker. Neither the gallery index nor permission handles cross IPC. */
class CameraActivity : ComponentActivity() {
    internal companion object {
        const val PATHS = "mediaPaths"
        const val CAPTURES = "capturePaths"
        const val MAX_ITEMS = 100
    }

    internal val thumbnails by lazy {
        ImageLoader.Builder(this).components { add(VideoFrameDecoder.Factory()) }
            .diskCachePolicy(CachePolicy.DISABLED).build()
    }
    internal val camera by lazy { CameraSession(this, ::addCapture, ::notice) }
    internal var canUseCamera by mutableStateOf(false)
    internal var canReadLibrary by mutableStateOf(false)
    internal var limited by mutableStateOf(false)
    internal var sound by mutableStateOf(false)
    internal var loading by mutableStateOf(false)
    internal var problem by mutableStateOf<String?>(null)
    internal var progress by mutableIntStateOf(0)
    internal val selection = mutableStateListOf<MediaItem>()
    internal var extras by mutableStateOf(emptyList<MediaItem>())
    private var library by mutableStateOf(emptyList<MediaItem>())
    internal val albums by derivedStateOf {
        albumsFor(if (extras.isEmpty()) library else (extras + library).distinctBy { it.uri })
    }
    internal var cameraBlocked by mutableStateOf(false)
    internal var libraryBlocked by mutableStateOf(false)

    private var query: Job? = null
    private var importing: Job? = null
    private var audioRequested = false
    private val mediaPermissions = when {
        Build.VERSION.SDK_INT >= 34 -> arrayOf(
            permission.READ_MEDIA_IMAGES, permission.READ_MEDIA_VIDEO,
            permission.READ_MEDIA_VISUAL_USER_SELECTED
        )
        Build.VERSION.SDK_INT >= 33 -> arrayOf(permission.READ_MEDIA_IMAGES, permission.READ_MEDIA_VIDEO)
        else -> arrayOf(permission.READ_EXTERNAL_STORAGE)
    }
    private val askCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        canUseCamera = it
        cameraBlocked = !it && !shouldShowRequestPermissionRationale(permission.CAMERA)
    }
    private val askLibrary = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        libraryBlocked = mediaPermissions.none(::granted) &&
            mediaPermissions.none(::shouldShowRequestPermissionRationale)
        refreshGallery()
    }
    private val askAudio = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        sound = it
        if (!it) notice("Video will be silent. Allow microphone access in Settings to record sound.")
    }
    private val photoPicker = registerForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(MAX_ITEMS)
    ) { uris ->
        if (uris.isNotEmpty()) lifecycleScope.launch {
            val picked = withContext(Dispatchers.IO) {
                uris.take(MAX_ITEMS).mapNotNull { runCatching { contentResolver.pickedMedia(it) }.getOrNull() }
            }
            if (picked.size < uris.size) notice("Some items couldn’t be opened.")
            extras = (picked + extras).distinctBy { it.uri }
            val fresh = picked.filter { file -> selection.none { it.uri == file.uri } }
            val space = MAX_ITEMS - selection.size
            selection.addAll(fresh.take(space))
            if (fresh.size > space) limitReached()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val bars = SystemBarStyle.dark(android.graphics.Color.BLACK)
        enableEdgeToEdge(statusBarStyle = bars, navigationBarStyle = bars)
        canUseCamera = granted(permission.CAMERA)
        if (!canUseCamera && savedInstanceState == null) askCamera.launch(permission.CAMERA)
        setContent { CameraScreen(this) }
    }

    override fun onResume() {
        super.onResume()
        canUseCamera = granted(permission.CAMERA)
        if (!granted(permission.RECORD_AUDIO)) sound = false
        refreshGallery()
    }

    override fun onStop() {
        camera.stop()
        super.onStop()
    }

    override fun onDestroy() {
        camera.close()
        thumbnails.shutdown()
        super.onDestroy()
    }

    private fun granted(name: String) = checkSelfPermission(name) == PackageManager.PERMISSION_GRANTED

    internal fun requestCamera() {
        if (cameraBlocked) appSettings() else askCamera.launch(permission.CAMERA)
    }

    internal fun requestLibrary() {
        if (libraryBlocked && !canReadLibrary) appSettings() else askLibrary.launch(mediaPermissions)
    }

    private fun appSettings() {
        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, "package:$packageName".toUri()))
    }

    internal fun browse() {
        photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
    }

    internal fun toggleSound() {
        if (sound) sound = false
        else if (granted(permission.RECORD_AUDIO)) sound = true
        else askAudio.launch(permission.RECORD_AUDIO)
    }

    internal fun chooseMode(video: Boolean) {
        if (video && !audioRequested && canUseCamera) {
            audioRequested = true
            toggleSound()
        }
        camera.changeMode(video)
    }

    internal fun refreshGallery() {
        query?.cancel()
        canReadLibrary = mediaPermissions.any(::granted)
        limited = canReadLibrary && Build.VERSION.SDK_INT >= 33 &&
            !(granted(permission.READ_MEDIA_IMAGES) && granted(permission.READ_MEDIA_VIDEO))
        problem = null
        if (!canReadLibrary) {
            loading = false
            library = emptyList()
            selection.removeAll { selected -> extras.none { it.uri == selected.uri } }
            return
        }
        loading = true
        query = lifecycleScope.launch {
            try {
                library = withContext(Dispatchers.IO) { contentResolver.recentMedia() }
                val chosen = selection.mapTo(hashSetOf()) { it.uri }
                val available = library.filter { it.uri in chosen }.mapTo(hashSetOf()) { it.uri }
                val removed = selection.removeAll { file ->
                    extras.none { it.uri == file.uri } && file.uri !in available
                }
                if (removed) notice("Some selected media is no longer available.")
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                library = emptyList()
                problem = "Couldn’t load your gallery"
            } finally {
                if (isActive) loading = false
            }
        }
    }

    private fun addCapture(item: MediaItem) {
        extras = listOf(item) + extras
        selection.add(item)
    }

    internal fun toggle(item: MediaItem) {
        if (progress > 0 || camera.busy) return
        if (selection.removeAll { it.uri == item.uri }) return
        if (selection.size == MAX_ITEMS) limitReached() else selection.add(item)
    }

    internal fun shutter() {
        if (camera.recordingVideo) camera.stop()
        else if (selection.size >= MAX_ITEMS) limitReached()
        else camera.shoot(sound)
    }

    internal fun attach() {
        if (importing != null || camera.busy || selection.isEmpty()) return
        val items = selection.toList()
        progress = 1
        importing = lifecycleScope.launch {
            try {
                val files = withContext(Dispatchers.IO) {
                    importSelection(File(filesDir, "media_history"), items, { item ->
                        item.capture?.inputStream() ?: contentResolver.openInputStream(item.uri.toUri())
                            ?: error("Could not read selection")
                    }) { index -> runOnUiThread { if (importing != null) progress = index } }
                }
                val paths = ArrayList(files.map { it.path })
                val captures = ArrayList(paths.filterIndexed { i, _ -> items[i].capture != null })
                setResult(RESULT_OK, Intent().putStringArrayListExtra(PATHS, paths)
                    .putStringArrayListExtra(CAPTURES, captures))
                finish()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                notice("Couldn’t add media. Check free space and access, then try again.")
            } finally {
                importing = null
                progress = 0
            }
        }
    }

    internal fun cancelImport() = importing?.cancel()
    private fun limitReached() = notice("Choose up to $MAX_ITEMS items at once.")
    private fun notice(message: String) = Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
}
