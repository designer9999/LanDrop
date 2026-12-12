package io.github.designer9999.landrop.updates

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.pm.PackageInfoCompat
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.PluginManager
import io.github.designer9999.landrop.BuildConfig
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.URL
import javax.net.ssl.HttpsURLConnection

private const val RELEASES = "https://github.com/designer9999/LanDrop/releases/"
private const val APK = "landrop-android-arm64-release.apk"

/**
 * Serialized on the plugin's update worker. No URL, path, digest, package name
 * or session ID comes from the webview. Only this app can be upgraded.
 */
internal class AndroidUpdates(private val context: Context) {
    private val pm = context.packageManager
    private val installer = pm.packageInstaller
    private var release: Release? = null
    private var staged: Int? = null

    fun allowed() = Build.VERSION.SDK_INT < 26 || pm.canRequestPackageInstalls()

    fun check(): JSObject {
        release = null
        staged = null
        // Discard abandoned downloads, including one left by a previous process.
        installer.mySessions.filter { it.appPackageName == context.packageName && !it.isActive }
            .forEach { runCatching { installer.abandonSession(it.sessionId) } }
        val manifest = fetch("latest/download/latest.json") { input ->
            val bytes = ByteArrayOutputStream()
            copyBounded(input, bytes, 512 * 1024)
            JSONObject(bytes.toString("UTF-8"))
        }
        if (!manifest.has("androidSha256") || "arm64-v8a" !in Build.SUPPORTED_ABIS) return JSObject()
        val next = Release(manifest.getString("version"), manifest.getString("androidSha256"))
        if (next.code <= BuildConfig.VERSION_CODE) return JSObject()
        release = next
        return JSObject().apply {
            put("version", next.version)
            put("body", manifest.optString("notes"))
            put("needsPermission", !allowed())
        }
    }

    private fun <T> fetch(path: String, read: (InputStream) -> T): T {
        val connection = URL(RELEASES + path).openConnection() as HttpsURLConnection
        connection.connectTimeout = 15_000
        connection.readTimeout = 30_000
        connection.useCaches = false
        try {
            check(connection.responseCode == 200) { "GitHub returned HTTP ${connection.responseCode}" }
            return connection.inputStream.use(read)
        } finally {
            connection.disconnect()
        }
    }

    // Stage before flushing the chat. Commit then takes no file or network I/O.
    fun download() {
        val next = checkNotNull(release) { "Check for a new release first" }
        check(allowed()) { "Android needs permission to update LanDrop" }
        check(staged == null) { "An update is already staged" }
        val file = File(context.cacheDir, "landrop-upgrade.apk")
        try {
            fetch("download/v${next.version}/$APK") { input ->
                file.outputStream().use { next.copyApk(input, it) }
            }
            verifyPackage(file, next)
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                setAppPackageName(context.packageName)
                setSize(file.length())
                if (Build.VERSION.SDK_INT >= 31) {
                    setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                }
            }
            val id = installer.createSession(params)
            try {
                installer.openSession(id).use { session ->
                    session.openWrite("base.apk", 0, file.length()).use { output ->
                        file.inputStream().use { it.copyTo(output) }
                        session.fsync(output)
                    }
                }
                staged = id
            } catch (e: Exception) {
                installer.abandonSession(id)
                throw e
            }
        } finally {
            file.delete()
        }
    }

    @Suppress("DEPRECATION")
    private fun verifyPackage(file: File, next: Release) {
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES
            else PackageManager.GET_SIGNATURES
        fun signers(info: PackageInfo) = if (Build.VERSION.SDK_INT >= 28) {
            info.signingInfo?.apkContentsSigners
        } else info.signatures

        val apk = requireNotNull(pm.getPackageArchiveInfo(file.path, flags)) { "Invalid APK" }
        require(apk.packageName == context.packageName && apk.versionName == next.version &&
            PackageInfoCompat.getLongVersionCode(apk) == next.code && next.code > BuildConfig.VERSION_CODE) {
            "This APK is not the expected LanDrop upgrade"
        }
        val current = signers(pm.getPackageInfo(context.packageName, flags))
        require(!current.isNullOrEmpty() && current.contentEquals(signers(apk))) {
            "The signing certificate differs from this installation"
        }
    }

    fun install(invoke: Invoke) {
        val id = checkNotNull(staged) { "No LanDrop update is staged" }
        check(allowed() && PluginManager.activity?.hasWindowFocus() == true) {
            "Return to LanDrop and try again"
        }
        staged = null
        // PackageInstaller fills status extras into this explicit, private callback.
        val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        val result = PendingIntent.getBroadcast(context, id, Intent(context, UpdateResult::class.java),
            flags or PendingIntent.FLAG_UPDATE_CURRENT)
        UpdateResult.waitFor(id, invoke)
        try {
            installer.openSession(id).use { it.commit(result.intentSender) }
        } catch (e: Exception) {
            UpdateResult.clear(id)
            installer.abandonSession(id)
            throw e
        }
    }
}
