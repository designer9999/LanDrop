package io.github.designer9999.landrop.camera

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import coil.request.ImageRequest

@Composable
internal fun RecentStrip(picker: CameraActivity, modifier: Modifier) {
    val recent = picker.albums.first().items
    val state = rememberLazyListState()
    LaunchedEffect(picker.extras.firstOrNull()) { state.scrollToItem(0) }
    if (recent.isEmpty()) {
        Box(modifier, contentAlignment = Alignment.Center) {
            GalleryStatus(picker, compact = true)
        }
        return
    }
    LazyRow(
        modifier, state = state,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        contentPadding = PaddingValues(horizontal = 8.dp)
    ) {
        items(recent, key = { it.uri }) {
            Tile(picker, it, Modifier.fillParentMaxHeight().aspectRatio(1f).clip(MaterialTheme.shapes.small))
        }
    }
}

@Composable
internal fun Gallery(picker: CameraActivity, collapse: () -> Unit) {
    var current by remember { mutableStateOf("recent") }
    val albums = picker.albums
    val album = albums.find { it.id == current } ?: albums.first()
    val files = album.items
    Surface(Modifier.fillMaxSize()) {
        Column {
            Row(
                Modifier.fillMaxWidth().height(64.dp).padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(onClick = collapse) { Icon(Icons.Rounded.KeyboardArrowDown, "Return to camera") }
                Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                    var open by remember { mutableStateOf(false) }
                    TextButton(onClick = { open = true }) {
                        Text(album.title, Modifier.weight(1f, fill = false), maxLines = 1,
                            overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleLarge)
                        Icon(Icons.Rounded.ArrowDropDown, "Choose album")
                    }
                    DropdownMenu(open, { open = false }, Modifier.widthIn(min = 228.dp, max = 320.dp)) {
                        albums.forEach { option ->
                            val contents = option.items
                            DropdownMenuItem(
                                text = {
                                    Column {
                                        Text(option.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        Text(if (contents.size == 1) "1 item" else "${contents.size} items",
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            style = MaterialTheme.typography.bodySmall)
                                    }
                                },
                                leadingIcon = {
                                    contents.firstOrNull()?.let {
                                        Thumbnail(picker, it, Modifier.size(40.dp).clip(MaterialTheme.shapes.small))
                                    }
                                },
                                trailingIcon = {
                                    if (album.id == option.id) Icon(Icons.Rounded.Check, "Selected")
                                },
                                onClick = { current = option.id; open = false },
                                modifier = Modifier.heightIn(min = 64.dp)
                            )
                        }
                    }
                }
                IconButton(onClick = picker::browse) { Icon(Icons.Rounded.AddPhotoAlternate, "Use Android photo picker") }
            }
            if (picker.limited || (!picker.canReadLibrary && files.isNotEmpty())) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(if (picker.limited) "Limited access" else "Only your picks",
                        Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                    TextButton(onClick = picker::requestLibrary) {
                        Text(if (picker.limited) "Manage access" else "Allow access")
                    }
                }
            }
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                if (files.isEmpty()) GalleryStatus(picker)
                else key(album.id) {
                    BoxWithConstraints(Modifier.fillMaxSize()) {
                        LazyVerticalGrid(
                            columns = GridCells.Fixed(maxOf(3, (maxWidth / 128.dp).toInt())),
                            modifier = Modifier.fillMaxSize(),
                            horizontalArrangement = Arrangement.spacedBy(2.dp),
                            verticalArrangement = Arrangement.spacedBy(2.dp)
                        ) {
                            items(files, key = { it.uri }) {
                                Tile(picker, it, Modifier.fillMaxWidth().aspectRatio(1f))
                            }
                        }
                    }
                }
            }
            if (picker.selection.isNotEmpty()) {
                Row(
                    Modifier.fillMaxWidth().padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    val state = rememberLazyListState()
                    LaunchedEffect(picker.selection.size) {
                        if (picker.selection.isNotEmpty()) state.scrollToItem(picker.selection.lastIndex)
                    }
                    LazyRow(
                        Modifier.weight(1f).height(56.dp), state = state,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        items(picker.selection, key = { it.uri }) { item ->
                            Box(Modifier.size(56.dp).clip(MaterialTheme.shapes.small)
                                .clickable(onClickLabel = "Remove ${item.name}") { picker.toggle(item) }) {
                                Thumbnail(picker, item, Modifier.fillMaxSize())
                                Icon(Icons.Rounded.Close, "Remove ${item.name}", Modifier.align(Alignment.TopEnd)
                                    .size(22.dp).background(Color.Black.copy(alpha = .75f), CircleShape).padding(3.dp),
                                    tint = Color.White)
                            }
                        }
                    }
                    AddButton(picker)
                }
            }
        }
    }
}

@Composable
private fun GalleryStatus(picker: CameraActivity, compact: Boolean = false) {
    val denied = !picker.canReadLibrary
    val message = when {
        denied -> "Show recent photos and videos"
        picker.problem != null -> picker.problem!!
        else -> "No photos or videos here"
    }
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        if (picker.loading) {
            CircularProgressIndicator(Modifier.size(28.dp))
            return@Column
        }
        if (!compact) Text(message, style = MaterialTheme.typography.titleMedium)
        if (denied || picker.problem != null) {
            FilledTonalButton(onClick = if (denied) picker::requestLibrary else picker::refreshGallery) {
                Icon(Icons.Rounded.PhotoLibrary, null)
                Spacer(Modifier.width(8.dp))
                Text(when {
                    !denied -> "Retry"
                    picker.libraryBlocked -> "Open settings"
                    compact -> "Show recent media"
                    else -> "Allow access"
                })
            }
        }
        if (!compact || (!denied && picker.problem == null)) {
            FilledTonalButton(onClick = picker::browse) { Text("Use Android photo picker") }
        }
    }
}

@Composable
private fun Tile(picker: CameraActivity, item: MediaItem, modifier: Modifier) {
    val index = picker.selection.indexOfFirst { it.uri == item.uri }
    val selected = index >= 0
    val palette = MaterialTheme.colorScheme
    val duration = if (item.video && item.durationMs > 0) mediaTime(item.durationMs) else ""
    val kind = if (item.video) "Video $duration" else "Photo"
    Box(modifier
        .background(palette.surfaceContainerHighest)
        .semantics(mergeDescendants = true) {
            contentDescription = "$kind, ${item.name}"
            if (selected) stateDescription = "Selected, item ${index + 1}"
        }
        .toggleable(value = selected, role = Role.Checkbox) { picker.toggle(item) }
    ) {
        Thumbnail(picker, item, Modifier.matchParentSize())
        if (item.video) {
            Row(
                Modifier.align(Alignment.BottomStart).padding(4.dp)
                    .background(Color.Black.copy(alpha = .75f), CircleShape)
                    .padding(horizontal = 5.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(Icons.Rounded.Videocam, null, Modifier.size(14.dp), tint = Color.White)
                if (duration.isNotEmpty()) Text(duration, Modifier.padding(start = 3.dp),
                    color = Color.White, style = MaterialTheme.typography.labelSmall, maxLines = 1)
            }
        }
        if (selected) {
            Box(Modifier.matchParentSize().background(Color.Black.copy(alpha = .2f)).border(3.dp, palette.primary))
            Box(Modifier.align(Alignment.TopEnd).padding(5.dp)
                .size(26.dp).background(palette.primary, CircleShape), contentAlignment = Alignment.Center) {
                Text("${index + 1}", color = palette.onPrimary, style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}

@Composable
private fun Thumbnail(picker: CameraActivity, item: MediaItem, modifier: Modifier) {
    val request = remember(item.uri) {
        ImageRequest.Builder(picker).data(item.uri).size(384).build()
    }
    Box(modifier.background(MaterialTheme.colorScheme.surfaceContainerHigh), contentAlignment = Alignment.Center) {
        Icon(if (item.video) Icons.Rounded.Videocam else Icons.Rounded.Image, null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant)
        AsyncImage(request, contentDescription = null, imageLoader = picker.thumbnails,
            modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
    }
}
