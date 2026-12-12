package io.github.designer9999.landrop.camera

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.io.IOException
import java.nio.file.Files

class MediaLibraryTest {
    private val photo = MediaItem("content://test/1", "Winter.jpg", folder = "1", folderName = "Camera")
    private val movie = MediaItem("content://test/2", "Snow.mp4", video = true, favorite = true,
        folder = "2", folderName = "Screenshots")

    @Test fun albumsKeepRecencyAndDoNotMixFoldersWithIdenticalNames() {
        val other = photo.copy(uri = "content://test/3", folder = "3")
        val items = listOf(movie, other, photo)
        val albums = albumsFor(items)
        assertEquals(items, albums.first().items)
        assertEquals(listOf("recent", "favorites", "videos", "photos", "folder-2", "folder-3", "folder-1"),
            albums.map { it.id })
        assertEquals(listOf(movie), albums[1].items)
        assertEquals(listOf(other, photo), albums[3].items)
        assertTrue(albumsFor(emptyList()).single().items.isEmpty())
    }

    @Test fun durationLabelsAreReadableForLongAndVeryShortClips() {
        assertEquals("0:00", mediaTime(450))
        assertEquals("1:02", mediaTime(62004))
        assertEquals("2:03:04", mediaTime(7384000))
    }

    @Test fun displayNamesStayInsideTheirPrivateFolder() {
        assertEquals("Winter.jpg", mediaName(photo.copy(name = "../../Winter.jpg")))
        assertEquals("Winter.jpg", mediaName(photo.copy(name = "folder\\Winter.jpg..")))
        assertEquals("media.mp4", mediaName(movie.copy(name = "..")))
        assertEquals("media.png", mediaName(photo.copy(name = "ø".repeat(200) + ".png")))
        assertEquals("a_b.jpg", mediaName(photo.copy(name = "a\u202eb.jpg")))
    }

    @Test fun sameNamesStayDistinctWithOriginalBytesAndSelectionOrder() = runBlocking {
        val root = Files.createTempDirectory("camera").toFile()
        try {
            val steps = mutableListOf<Int>()
            val items = listOf(photo, photo.copy(uri = "content://test/2"))
            val files = importSelection(root, items, { it.uri.byteInputStream() }, steps::add)
            assertEquals(listOf(1, 2), steps)
            assertEquals(items.map { it.uri }, files.map(File::readText))
            assertEquals(listOf(photo.name, photo.name), files.map { it.name })
            assertNotEquals(files[0].parent, files[1].parent)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test fun interruptedImportsRemoveOnlyTheNewBatch() {
        for (cause in listOf(IOException("missing"), CancellationException("stopped"))) {
            val root = Files.createTempDirectory("rollback").toFile()
            try {
                val kept = File(root, "original.jpg").apply { writeText("untouched") }
                assertThrows(cause.javaClass) {
                    runBlocking {
                        importSelection(root, listOf(photo, movie), {
                            if (it.video) throw cause else kept.inputStream()
                        }) {}
                    }
                }
                assertEquals(listOf(kept), root.listFiles()!!.toList())
                assertEquals("untouched", kept.readText())
            } finally {
                root.deleteRecursively()
            }
        }
    }
}
