package io.github.designer9999.landrop

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AttachmentMetadataTest {
    private val noPlatformEntry: (String) -> String? = { null }

    @Test
    fun voiceNoteAndOtherAudioExtensionsResolveToAudioTypes() {
        val expected = mapOf(
            "note.m4a" to "audio/mp4",
            "note.weba" to "audio/webm",
            "note.ogg" to "audio/ogg",
            "note.opus" to "audio/ogg",
            "song.mp3" to "audio/mpeg",
            "song.wav" to "audio/wav",
            "song.aac" to "audio/aac",
            "song.flac" to "audio/flac",
        )
        for ((name, mime) in expected) {
            assertEquals(name, mime, mimeTypeForName(name, noPlatformEntry))
        }
    }

    @Test
    fun webmIsVideoAndWebaIsAudio() {
        assertEquals("video/webm", mimeTypeForName("clip.webm", noPlatformEntry))
        assertEquals("audio/webm", mimeTypeForName("voice.weba", noPlatformEntry))
    }

    @Test
    fun everyTypeOfTheFormerHandWrittenTableStillResolves() {
        val expected = mapOf(
            "a.jpg" to "image/jpeg",
            "a.jpeg" to "image/jpeg",
            "a.png" to "image/png",
            "a.gif" to "image/gif",
            "a.webp" to "image/webp",
            "a.bmp" to "image/bmp",
            "a.mp4" to "video/mp4",
            "a.mkv" to "video/x-matroska",
            "a.avi" to "video/x-msvideo",
            "a.mov" to "video/quicktime",
            "a.webm" to "video/webm",
            "a.pdf" to "application/pdf",
            "a.txt" to "text/plain",
            "a.zip" to "application/zip",
        )
        for ((name, mime) in expected) {
            assertEquals(name, mime, mimeTypeForName(name, noPlatformEntry))
        }
    }

    @Test
    fun thePlatformTableWinsAndReceivesTheLowerCaseExtension() {
        val asked = mutableListOf<String>()
        val platform: (String) -> String? = { extension ->
            asked += extension
            if (extension == "m4a") "audio/mpeg" else null
        }
        assertEquals("audio/mpeg", mimeTypeForName("Voice Note.M4A", platform))
        assertEquals("audio/flac", mimeTypeForName("album.tar.FLAC", platform))
        assertEquals(listOf("m4a", "flac"), asked)
    }

    @Test
    fun aBlankPlatformAnswerFallsBackToTheTable() {
        assertEquals("audio/ogg", mimeTypeForName("note.opus") { " " })
    }

    @Test
    fun unknownOrMissingExtensionsHaveNoType() {
        assertNull(mimeTypeForName("archive.landrop-unknown", noPlatformEntry))
        assertNull(mimeTypeForName("README", noPlatformEntry))
        assertNull(mimeTypeForName("trailing.", noPlatformEntry))
        assertNull(mimeTypeForName("", noPlatformEntry))
    }

    @Test
    fun historyPrefixIsStrippedOnlyWhenItIsAUuidFollowedByAName() {
        val uuid = "3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b"
        assertEquals("report.pdf", historyDisplayName("${uuid}_report.pdf"))
        assertEquals("my_holiday_photo.jpg", historyDisplayName("${uuid}_my_holiday_photo.jpg"))
        assertEquals("report.pdf", historyDisplayName("${uuid.uppercase()}_report.pdf"))
        // A second UUID belongs to the user's own file name.
        assertEquals("${uuid}_x.txt", historyDisplayName("${uuid}_${uuid}_x.txt"))
        // Not the history shape: left alone.
        assertEquals("report.pdf", historyDisplayName("report.pdf"))
        assertEquals("${uuid}_", historyDisplayName("${uuid}_"))
        assertEquals("$uuid.pdf", historyDisplayName("$uuid.pdf"))
        assertEquals("3f2b8c1e_report.pdf", historyDisplayName("3f2b8c1e_report.pdf"))
        assertEquals("x${uuid}_report.pdf", historyDisplayName("x${uuid}_report.pdf"))
    }

    @Test
    fun onlyHistoryCopiesLoseThePrefixOnExport() {
        val uuid = "3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b"
        val directory = Files.createTempDirectory("landrop-export-name-").toFile()
        try {
            val history = File(directory, "media_history").apply { mkdir() }
            val received = File(directory, "received").apply { mkdir() }
            val sibling = File(directory, "media_history-other").apply { mkdir() }
            val sent = File(history, "${uuid}_photo.jpg").apply { writeText("fixture") }
            val nested = File(File(history, "peer").apply { mkdir() }, "${uuid}_clip.mp4")
                .apply { writeText("fixture") }
            val incoming = File(received, "${uuid}_photo.jpg").apply { writeText("fixture") }
            val lookalike = File(sibling, "${uuid}_photo.jpg").apply { writeText("fixture") }

            assertEquals("photo.jpg", exportDisplayName(sent, history))
            assertEquals("clip.mp4", exportDisplayName(nested, history))
            assertEquals("photo.jpg", exportDisplayName(File(history, "../media_history/${sent.name}"), history))
            assertEquals(incoming.name, exportDisplayName(incoming, history))
            assertEquals(lookalike.name, exportDisplayName(lookalike, history))
        } finally {
            directory.deleteRecursively()
        }
    }

    @Test
    fun contentUrisWithoutADisplayNameGetATypedFallbackName() {
        assertEquals("IMG_42.png", fallbackContentName("content://media/external/file/7", "image/png", 42))
        assertEquals("IMG_42.jpg", fallbackContentName("content://media/picker/0/image%3A31", "", 42))
        assertEquals("VID_42.webm", fallbackContentName("content://x/y", "video/webm", 42))
        assertEquals("VID_42.mp4", fallbackContentName("content://docs/document/video%3A9", "", 42))
        assertEquals("file_42", fallbackContentName("content://x/y", "application/pdf", 42))
        // A malformed escape must not fail the lookup.
        assertEquals("file_42", fallbackContentName("content://x/%zz", "", 42))
    }

    @Test
    fun fallbackTableOnlyNamesConcreteTypes() {
        for ((extension, mime) in FALLBACK_MIME_TYPES) {
            assertEquals(extension, extension.lowercase(), extension)
            assertTrue(mime, Regex("[a-z]+/[a-z0-9.+-]+").matches(mime))
        }
    }
}
