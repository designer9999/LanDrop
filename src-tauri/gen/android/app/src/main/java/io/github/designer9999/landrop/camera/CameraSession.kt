package io.github.designer9999.landrop.camera

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.ComponentActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.video.FileOutputOptions
import androidx.camera.video.Recording
import androidx.camera.video.VideoRecordEvent
import androidx.camera.view.CameraController
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.camera.view.video.AudioConfig
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit

/** One foreground preview. Bind either stills or video so lower-end cameras work too. */
internal class CameraSession(
    private val owner: ComponentActivity,
    private val captured: (MediaItem) -> Unit,
    private val notify: (String) -> Unit
) {
    private val executor = ContextCompat.getMainExecutor(owner)
    private val folder = File(owner.cacheDir, "camera-takes")
    private val controller by lazy { LifecycleCameraController(owner) }
    private var preview: PreviewView? = null
    private var recording by mutableStateOf<Recording?>(null)
    private var front = false
    var ready by mutableStateOf(false)
        private set
    var unavailable by mutableStateOf(false)
        private set
    var canFlip by mutableStateOf(false)
        private set
    var hasFlash by mutableStateOf(false)
        private set
    var flash by mutableStateOf(false)
        private set
    var video by mutableStateOf(false)
        private set
    var saving by mutableStateOf(false)
        private set
    var elapsed by mutableLongStateOf(0L)
        private set
    val recordingVideo get() = recording != null
    val busy get() = recordingVideo || saving

    init {
        // Any captures left here came from an interrupted session. Attached files live elsewhere.
        folder.deleteRecursively()
    }

    fun attach(view: PreviewView) {
        preview = view
        view.implementationMode = PreviewView.ImplementationMode.COMPATIBLE
        view.previewStreamState.observe(owner) {
            if (preview === view) {
                ready = it == PreviewView.StreamState.STREAMING
                if (ready) hasFlash = controller.cameraInfo?.hasFlashUnit() == true
            }
        }
        val init = controller.initializationFuture
        init.addListener({
            if (preview !== view) return@addListener
            try {
                init.get()
                val back = controller.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)
                val selfie = controller.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA)
                canFlip = back && selfie
                if (!back) front = true
                bind()
            } catch (_: Exception) {
                unavailable = true
            }
        }, executor)
    }

    private fun bind() {
        if (busy) return
        unavailable = false
        flash = false
        hasFlash = false
        try {
            controller.unbind()
            controller.cameraSelector = if (front) CameraSelector.DEFAULT_FRONT_CAMERA
                else CameraSelector.DEFAULT_BACK_CAMERA
            controller.setEnabledUseCases(
                if (video) CameraController.VIDEO_CAPTURE else CameraController.IMAGE_CAPTURE
            )
            controller.imageCaptureFlashMode = ImageCapture.FLASH_MODE_OFF
            preview?.controller = controller
            controller.bindToLifecycle(owner)
            hasFlash = controller.cameraInfo?.hasFlashUnit() == true
        } catch (_: Exception) {
            ready = false
            unavailable = true
        }
    }

    fun detach() {
        if (preview == null) return
        stop()
        preview?.previewStreamState?.removeObservers(owner)
        preview?.controller = null
        preview = null
        controller.unbind()
        flash = false
        ready = false
    }

    fun changeMode(enabled: Boolean) {
        if (busy || video == enabled) return
        video = enabled
        if (preview != null) bind()
    }

    fun flip() {
        if (!canFlip || busy) return
        front = !front
        bind()
    }

    fun toggleFlash() {
        if (!ready || !hasFlash || busy) return
        flash = !flash
        if (video) controller.enableTorch(flash)
        else controller.imageCaptureFlashMode = if (flash) ImageCapture.FLASH_MODE_ON
            else ImageCapture.FLASH_MODE_OFF
    }

    fun shoot(sound: Boolean) {
        if (!ready || busy) return
        val stamp = SimpleDateFormat("yyyyMMdd_HHmmss_SSS", Locale.ROOT).format(Date())
        val file = File(folder, if (video) "VID_$stamp.mp4" else "IMG_$stamp.jpg")
        try {
            check(folder.isDirectory || folder.mkdirs())
            if (video) {
                val audio = if (sound && owner.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
                    PackageManager.PERMISSION_GRANTED) AudioConfig.create(true)
                    else AudioConfig.AUDIO_DISABLED
                elapsed = 0
                recording = controller.startRecording(
                    FileOutputOptions.Builder(file).build(), audio, executor
                ) { event ->
                    elapsed = TimeUnit.NANOSECONDS.toMillis(event.recordingStats.recordedDurationNanos)
                    if (event is VideoRecordEvent.Finalize) {
                        recording = null
                        finish(file, !event.hasError() || event.error == VideoRecordEvent.Finalize.ERROR_SOURCE_INACTIVE, elapsed)
                    }
                }
            } else {
                saving = true
                controller.takePicture(
                    ImageCapture.OutputFileOptions.Builder(file).build(), executor,
                    object : ImageCapture.OnImageSavedCallback {
                        override fun onImageSaved(result: ImageCapture.OutputFileResults) = finish(file, true)
                        override fun onError(exception: ImageCaptureException) = finish(file, false)
                    }
                )
            }
        } catch (_: Exception) {
            finish(file, false)
        }
    }

    fun stop() {
        val current = recording ?: return
        if (saving) return
        saving = true
        current.stop()
    }

    private fun finish(file: File, success: Boolean, duration: Long = 0) {
        saving = false
        if (owner.isDestroyed || owner.isFinishing || !success || file.length() == 0L) {
            file.delete()
            if (!owner.isDestroyed && !owner.isFinishing) notify("Couldn’t save capture. Check storage and try again.")
            return
        }
        captured(MediaItem(Uri.fromFile(file).toString(), file.name, video, duration, capture = file))
    }

    fun close() {
        detach()
        folder.deleteRecursively()
    }
}
