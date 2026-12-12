package io.github.designer9999.landrop.updates

import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest

/** Tauri's Android versionCode encodes major.minor.patch as major*10^6 + minor*10^3 + patch. */
internal data class Release(val version: String, val digest: String) {
    val code: Long

    init {
        require(Regex("""(0|[1-9]\d{0,3})(\.(0|[1-9]\d{0,2})){2}""").matches(version)) {
            "Invalid LanDrop release version"
        }
        require(Regex("[0-9a-f]{64}").matches(digest)) { "Invalid Android release checksum" }
        code = version.split('.').fold(0L) { value, part -> 1000 * value + part.toLong() }
    }

    fun copyApk(input: InputStream, output: OutputStream) {
        val hash = MessageDigest.getInstance("SHA-256")
        copyBounded(input, output, 256 * 1024 * 1024, hash)
        val expected = digest.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        require(MessageDigest.isEqual(hash.digest(), expected)) { "Android update checksum mismatch" }
    }
}

internal fun copyBounded(input: InputStream, output: OutputStream, limit: Int, hash: MessageDigest? = null) {
    val buffer = ByteArray(64 * 1024)
    var remaining = limit
    while (true) {
        val count = input.read(buffer)
        if (count == -1) return
        require(count <= remaining) { "Release download exceeds the size limit" }
        remaining -= count
        hash?.update(buffer, 0, count)
        output.write(buffer, 0, count)
    }
}
