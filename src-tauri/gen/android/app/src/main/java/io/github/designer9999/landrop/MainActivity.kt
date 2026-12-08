package io.github.designer9999.landrop

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
    private lateinit var systemBars: SystemBarTheme

    override fun onCreate(savedInstanceState: Bundle?) {
        systemBars = SystemBarTheme(this)
        systemBars.applyRemembered()
        super.onCreate(savedInstanceState)
        applySystemBarInsets()
        requestNotificationPermission()
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        systemBars.follow(webView)
    }

    override fun onStart() {
        super.onStart()
        DiscoveryLock.acquire(this, LOCK_HOLDER)
    }

    override fun onResume() {
        super.onResume()
        // Every return to the foreground, not only the first launch: the service may have been
        // stopped from its notification or by the system while this activity stayed alive.
        LanDropForegroundService.start(this)
    }

    override fun onStop() {
        DiscoveryLock.release(LOCK_HOLDER)
        super.onStop()
    }

    private fun applySystemBarInsets() {
        val content = findViewById<View>(android.R.id.content) ?: return
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            // Edge-to-edge apps must make room for the on-screen keyboard themselves;
            // otherwise it covers the composer and the newest messages.
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
            insets
        }
        ViewCompat.requestApplyInsets(content)
    }

    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFICATION_PERMISSION_REQUEST)
    }

    private companion object {
        const val LOCK_HOLDER = "activity"
        const val NOTIFICATION_PERMISSION_REQUEST = 29171
    }
}
