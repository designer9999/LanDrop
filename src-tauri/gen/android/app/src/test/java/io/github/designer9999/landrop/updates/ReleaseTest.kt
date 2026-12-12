package io.github.designer9999.landrop.updates

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayOutputStream

class ReleaseTest {
    private val digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"

    @Test fun comparesVersionsAsAndroidCodes() {
        assertEquals(2_002_000L, Release("2.2.0", digest).code)
        assertEquals(2_010_003L, Release("2.10.3", digest).code)
    }

    @Test fun rejectsUnsafePathsAmbiguousVersionsAndBadHashes() {
        for (version in listOf("2.2", "2.2.0-beta", "../2.2.0", "2.002.0", "2.1.1000", "2.1.3/other")) {
            assertThrows(IllegalArgumentException::class.java) { Release(version, digest) }
        }
        assertThrows(IllegalArgumentException::class.java) { Release("2.2.0", "bad") }
    }

    @Test fun verifiesEveryByteAndBoundsDownloads() {
        val release = Release("2.3.0", digest)
        val output = ByteArrayOutputStream()
        release.copyApk("abc".byteInputStream(), output)
        assertEquals("abc", output.toString("UTF-8"))
        assertThrows(IllegalArgumentException::class.java) {
            release.copyApk("abd".byteInputStream(), output)
        }
        assertThrows(IllegalArgumentException::class.java) {
            copyBounded("abc".byteInputStream(), output, 2)
        }
    }
}
