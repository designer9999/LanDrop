package io.github.designer9999.landrop.camera

import androidx.activity.compose.BackHandler
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.launch

/** Keep the viewfinder and system bars dark independent of the chat's light/dark preference. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CameraScreen(picker: CameraActivity) {
    val camera = picker.camera
    val sheet = rememberStandardBottomSheetState()
    val scope = rememberCoroutineScope()
    val expanded = sheet.currentValue == SheetValue.Expanded
    val expand = { scope.launch { sheet.expand() }; Unit }
    val collapse = { scope.launch { sheet.partialExpand() }; Unit }
    var confirm by remember { mutableStateOf(false) }
    val close = {
        when {
            camera.busy -> camera.stop()
            picker.extras.any { it.capture != null } || picker.selection.isNotEmpty() -> confirm = true
            else -> picker.finish()
        }
    }
    BackHandler {
        when {
            picker.progress > 0 -> picker.cancelImport()
            expanded -> collapse()
            else -> close()
        }
    }

    MaterialTheme(colorScheme = darkColorScheme()) {
        CompositionLocalProvider(LocalContentColor provides Color.White) {
            BoxWithConstraints(Modifier.fillMaxSize().background(Color.Black).safeDrawingPadding()) {
                val compact = maxHeight < 500.dp
                val peek = if (compact) 152.dp else 244.dp
                val travel = with(androidx.compose.ui.platform.LocalDensity.current) {
                    (maxHeight - peek).toPx().coerceAtLeast(1f)
                }
                BottomSheetScaffold(
                    scaffoldState = rememberBottomSheetScaffoldState(bottomSheetState = sheet),
                    sheetPeekHeight = peek,
                    sheetMaxWidth = maxWidth,
                    sheetShape = RectangleShape,
                    sheetShadowElevation = 0.dp,
                    sheetContainerColor = Color.Transparent,
                    sheetDragHandle = null,
                    sheetSwipeEnabled = !camera.busy && picker.progress == 0,
                    containerColor = Color.Black,
                    sheetContent = {
                        // The recent strip is the collapsed sheet. The grid tracks the user's drag
                        // and takes over nested scrolling as soon as the sheet reaches the top.
                        val lift by remember(travel) {
                            derivedStateOf {
                                val y = runCatching { sheet.requireOffset() }.getOrDefault(travel)
                                (1f - y / travel).coerceIn(0f, 1f)
                            }
                        }
                        Box(Modifier.fillMaxSize()) {
                            if (lift < 1f) {
                                Controls(picker, compact, expand, Modifier.fillMaxWidth().height(peek))
                            }
                            if (lift > 0f) {
                                Box(Modifier.fillMaxSize().graphicsLayer { alpha = (lift * 5).coerceAtMost(1f) }) {
                                    Gallery(picker, collapse)
                                }
                            }
                        }
                    }
                ) {
                    if (!expanded) {
                        Viewfinder(picker, expand, close, Modifier.fillMaxSize().padding(bottom = peek))
                    }
                }
            }
        }
        if (confirm) {
            val captures = picker.extras.any { it.capture != null }
            AlertDialog(
                onDismissRequest = { confirm = false },
                title = { Text(if (captures) "Discard captures?" else "Clear selection?") },
                text = {
                    Text(if (captures) "New photos and videos will be deleted. Your gallery won’t change."
                        else "These items won’t be added to your message.")
                },
                confirmButton = { TextButton(onClick = picker::finish) { Text("Discard") } },
                dismissButton = { TextButton(onClick = { confirm = false }) { Text("Keep editing") } }
            )
        }
        if (picker.progress > 0) {
            AlertDialog(
                onDismissRequest = { picker.cancelImport() },
                title = { Text("Adding media") },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                        Text("Item ${picker.progress} of ${picker.selection.size}")
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                    }
                },
                confirmButton = { TextButton(onClick = { picker.cancelImport() }) { Text("Cancel") } }
            )
        }
    }
}

@Composable
private fun Viewfinder(picker: CameraActivity, expand: () -> Unit, close: () -> Unit, modifier: Modifier) {
    val camera = picker.camera
    val enabled = picker.canUseCamera && !camera.unavailable
    // PreviewView owns pinch zoom and tap focus. Observe a single upward swipe without
    // consuming its events. The strip and drag handle below use Material nested scrolling.
    Box(Modifier.fillMaxSize().pointerInput(camera.busy) {
        if (camera.busy) return@pointerInput
        awaitEachGesture {
            val down = awaitFirstDown(false, PointerEventPass.Initial)
            while (true) {
                val change = awaitPointerEvent(PointerEventPass.Initial).changes.singleOrNull() ?: break
                val delta = change.position - down.position
                if (-delta.y > 56.dp.toPx() && -delta.y > kotlin.math.abs(delta.x)) {
                    expand()
                    break
                }
                if (!change.pressed) break
            }
        }
    }) {
        if (enabled) {
            DisposableEffect(camera) { onDispose { camera.detach() } }
            AndroidView(
                factory = { PreviewView(it).also(camera::attach) },
                modifier = Modifier.fillMaxSize()
            )
            if (!camera.ready) CircularProgressIndicator(Modifier.align(Alignment.Center))
        }
        // The image stays edge to edge. Keep buttons above the bottom controls.
        Box(modifier) {
            if (!enabled) {
                Column(
                    Modifier.fillMaxSize().padding(horizontal = 16.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center
                ) {
                    Text(if (picker.canUseCamera) "Camera unavailable" else "Camera access is off",
                        style = MaterialTheme.typography.titleMedium)
                    TextButton(onClick = if (picker.canUseCamera) expand else picker::requestCamera) {
                        Text(when {
                            picker.canUseCamera -> "Open gallery"
                            picker.cameraBlocked -> "Open settings"
                            else -> "Allow camera"
                        })
                    }
                }
            }
            Row(
                Modifier.fillMaxWidth().padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                if (!camera.busy) CameraIcon(Icons.Rounded.Close, "Close camera", close)
                Spacer(Modifier.weight(1f))
                if (camera.recordingVideo) {
                    Surface(shape = CircleShape, color = Color.Black.copy(alpha = .72f), contentColor = Color.White) {
                        Text("●  ${mediaTime(camera.elapsed)}", Modifier.padding(horizontal = 16.dp, vertical = 10.dp))
                    }
                } else if (picker.selection.isNotEmpty() && !camera.busy) {
                    AddButton(picker)
                }
                Spacer(Modifier.weight(1f))
                if (camera.video && !camera.busy && enabled) {
                    CameraIcon(
                        if (picker.sound) Icons.Rounded.Mic else Icons.Rounded.MicOff,
                        if (picker.sound) "Mute video" else "Record with sound", picker::toggleSound
                    )
                }
                if (camera.hasFlash && !camera.busy && enabled) {
                    CameraIcon(
                        if (camera.flash) Icons.Rounded.FlashOn else Icons.Rounded.FlashOff,
                        if (camera.flash) "Turn off flash" else "Turn on flash", camera::toggleFlash
                    )
                }
            }
        }
    }
}

@Composable
private fun Controls(picker: CameraActivity, compact: Boolean, expand: () -> Unit, modifier: Modifier) {
    val camera = picker.camera
    val shadow = Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = .74f), Color.Black))
    Column(modifier.background(shadow), horizontalAlignment = Alignment.CenterHorizontally) {
        if (!camera.busy) {
            Box(Modifier.fillMaxWidth().height(if (compact) 18.dp else 32.dp)
                .clickable(onClickLabel = "Expand gallery", onClick = expand), contentAlignment = Alignment.Center) {
                Box(Modifier.size(36.dp, 4.dp).background(Color.White, CircleShape))
            }
            RecentStrip(picker, Modifier.fillMaxWidth().height(if (compact) 52.dp else 76.dp))
        } else Spacer(Modifier.height(if (compact) 70.dp else 108.dp))

        Box(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 20.dp), contentAlignment = Alignment.Center) {
            if (!camera.busy) {
                CameraIcon(Icons.Rounded.PhotoLibrary, "Open gallery", expand, Modifier.align(Alignment.CenterStart))
                if (compact) {
                    CameraIcon(
                        if (camera.video) Icons.Rounded.PhotoCamera else Icons.Rounded.Videocam,
                        if (camera.video) "Switch to photo" else "Switch to video",
                        { picker.chooseMode(!camera.video) }, Modifier.align(Alignment.CenterStart).padding(start = 52.dp)
                    )
                }
                if (camera.canFlip && picker.canUseCamera) {
                    CameraIcon(Icons.Rounded.Cameraswitch, "Switch camera", camera::flip, Modifier.align(Alignment.CenterEnd))
                }
            }
            val label = when {
                camera.recordingVideo -> "Stop recording"
                camera.video -> "Start recording"
                else -> "Take photo"
            }
            val available = !camera.saving && (camera.ready || camera.recordingVideo)
            Box(
                Modifier.size(if (compact) 64.dp else 76.dp).clip(CircleShape)
                    .border(4.dp, Color.White.copy(alpha = if (available) 1f else .45f), CircleShape)
                    .semantics { contentDescription = label }
                    .clickable(enabled = available, role = Role.Button, onClick = picker::shutter),
                contentAlignment = Alignment.Center
            ) {
                when {
                    camera.saving -> CircularProgressIndicator(Modifier.size(32.dp))
                    camera.recordingVideo -> Box(Modifier.size(26.dp).background(Color.White, MaterialTheme.shapes.extraSmall))
                    available -> Box(Modifier.fillMaxSize().padding(9.dp).background(
                        if (camera.video) MaterialTheme.colorScheme.error else Color.White, CircleShape))
                }
            }
        }

        if (!compact && !camera.busy) Modes(picker)
        else if (!compact) Spacer(Modifier.height(48.dp))
    }
}

@Composable
private fun Modes(picker: CameraActivity) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (video in listOf(false, true)) {
            val active = picker.camera.video == video
            TextButton(
                onClick = { picker.chooseMode(video) },
                modifier = Modifier.semantics { selected = active },
                colors = ButtonDefaults.textButtonColors(
                    containerColor = if (active) MaterialTheme.colorScheme.surfaceContainerHigh else Color.Transparent,
                    contentColor = if (active) MaterialTheme.colorScheme.primary else Color.White
                )
            ) { Text(if (video) "Video" else "Photo") }
        }
    }
}

@Composable
internal fun CameraIcon(icon: ImageVector, label: String, action: () -> Unit, modifier: Modifier = Modifier) {
    FilledIconButton(onClick = action, modifier = modifier.size(48.dp),
        colors = IconButtonDefaults.filledIconButtonColors(containerColor = Color.Black.copy(alpha = .56f),
            contentColor = Color.White)) {
        Icon(icon, label, Modifier.size(26.dp))
    }
}

@Composable
internal fun AddButton(picker: CameraActivity) {
    var confirm by remember { mutableStateOf(false) }
    Button(onClick = {
        if (picker.extras.any { it.capture != null && it !in picker.selection }) confirm = true
        else picker.attach()
    }, enabled = !picker.camera.busy) {
        Text("Add ${picker.selection.size}")
    }
    if (confirm) {
        AlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text("Discard unselected captures?") },
            text = { Text("Only the selected items will be added. Other photos and videos you just took will be deleted.") },
            confirmButton = {
                TextButton(onClick = { confirm = false; picker.attach() }) { Text("Discard and add") }
            },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text("Go back") } }
        )
    }
}
