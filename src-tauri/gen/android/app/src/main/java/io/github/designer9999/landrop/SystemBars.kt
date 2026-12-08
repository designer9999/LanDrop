package io.github.designer9999.landrop

import android.content.Context
import android.graphics.Color
import android.util.Log
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.content.edit
import androidx.core.graphics.drawable.toDrawable
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlin.math.pow

/** Parses "#rrggbb" into an opaque ARGB colour; anything else is rejected. */
internal fun parseOpaqueHexColor(value: String?): Int? {
    if (value == null || value.length != 7 || value[0] != '#') return null
    val rgb = value.substring(1)
    if (!rgb.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) return null
    return (0xFF000000L or rgb.toLong(16)).toInt()
}

/** WCAG relative luminance of an ARGB colour, ignoring alpha: 0.0 is black, 1.0 is white. */
internal fun relativeLuminance(color: Int): Double {
    fun channel(shift: Int): Double {
        val value = ((color shr shift) and 0xFF) / 255.0
        return if (value <= 0.03928) value / 12.92 else ((value + 0.055) / 1.055).pow(2.4)
    }
    return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
}

/**
 * Whether light (white) system bar icons are the readable choice on [background]: true exactly
 * when white has the higher WCAG contrast ratio against it, which is below a luminance of
 * about 0.179.
 */
internal fun needsLightIcons(background: Int): Boolean {
    val luminance = relativeLuminance(background)
    return 1.05 / (luminance + 0.05) >= (luminance + 0.05) / 0.05
}

/**
 * Keeps the system bars in step with the theme chosen inside the app, which is independent of
 * the device's light/dark setting and dark by default.
 *
 * The web layer owns the theme, so the page background is the source of truth. A small script,
 * injected next to wry's own document-start scripts, reports that colour whenever it changes.
 * The window background takes it (it is what shows behind the transparent bars, where
 * [MainActivity] insets the content) and the bar icons flip between light and dark to stay
 * readable on it. The last colour is remembered so the next launch starts with matching bars
 * instead of waiting for the page.
 */
internal class SystemBarTheme(private val activity: ComponentActivity) {
    private val preferences = activity.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    private var surface = preferences.getInt(KEY_SURFACE, DEFAULT_SURFACE)

    /** Edge-to-edge with the remembered colour. Call before the activity's content is set. */
    fun applyRemembered() = apply(surface)

    fun follow(webView: WebView) {
        // The WebView is opaque white until the page first paints; start from the theme instead.
        webView.setBackgroundColor(surface)
        try {
            // A WebView too old for either feature keeps the remembered colour.
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
                WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
            ) {
                // Any origin: the page is the app's own in release and the dev server in debug,
                // and the only thing a message can do is recolour the bars.
                val anyOrigin = setOf("*")
                WebViewCompat.addWebMessageListener(webView, JS_OBJECT, anyOrigin) { _, message, _, isMainFrame, _ ->
                    val color = parseOpaqueHexColor(message.data)
                    if (isMainFrame && color != null && color != surface) {
                        surface = color
                        preferences.edit { putInt(KEY_SURFACE, color) }
                        apply(color)
                    }
                }
                WebViewCompat.addDocumentStartJavaScript(webView, REPORT_SURFACE_SCRIPT, anyOrigin)
            }
        } catch (e: RuntimeException) {
            Log.w(TAG, "System bars will not follow the in-app theme", e)
        }
    }

    private fun apply(color: Int) {
        if (activity.isDestroyed) return
        activity.window.setBackgroundDrawable(color.toDrawable())
        // Transparent bars over the window background. Before API 26 the navigation bar icons
        // cannot be darkened, so a light theme there gets a dark scrim behind them instead.
        val style = if (needsLightIcons(color)) {
            SystemBarStyle.dark(Color.TRANSPARENT)
        } else {
            SystemBarStyle.light(Color.TRANSPARENT, LEGACY_NAVIGATION_SCRIM)
        }
        activity.enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
    }

    private companion object {
        const val TAG = "LanDropSystemBars"
        const val PREFERENCES = "landrop_ui"
        const val KEY_SURFACE = "surface_color"
        const val JS_OBJECT = "landropSystemBars"

        // The dark default surface painted by public/boot-theme.js before any theme is stored.
        val DEFAULT_SURFACE = Color.rgb(0x14, 0x12, 0x18)
        val LEGACY_NAVIGATION_SCRIM = Color.argb(0x80, 0x1b, 0x1b, 0x1b)

        // Reports the opaque background of <body> (or <html>) as "#rrggbb". The canvas reduces
        // every CSS colour syntax to sRGB bytes. Theme changes arrive as attribute changes on
        // the root or body; the delayed second look catches a colour that is still animating.
        val REPORT_SURFACE_SCRIPT = """
            (function () {
              if (window.top !== window) return;
              var last = null, probe = null, frame = 0, timer = 0;
              function toHex(color) {
                if (!probe) probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
                if (!probe) return null;
                probe.canvas.width = 1;
                probe.canvas.height = 1;
                probe.clearRect(0, 0, 1, 1);
                probe.fillStyle = "rgba(0, 0, 0, 0)";
                probe.fillStyle = color;
                probe.fillRect(0, 0, 1, 1);
                var pixel = probe.getImageData(0, 0, 1, 1).data;
                if (pixel[3] !== 255) return null;
                return "#" + ((1 << 24) | (pixel[0] << 16) | (pixel[1] << 8) | pixel[2]).toString(16).slice(1);
              }
              function surface() {
                var nodes = [document.body, document.documentElement];
                for (var i = 0; i < nodes.length; i++) {
                  if (!nodes[i]) continue;
                  var hex = toHex(getComputedStyle(nodes[i]).backgroundColor);
                  if (hex) return hex;
                }
                return null;
              }
              function report() {
                frame = 0;
                var port = window.$JS_OBJECT;
                if (!port) return;
                try {
                  var hex = surface();
                  if (hex && hex !== last) {
                    last = hex;
                    port.postMessage(hex);
                  }
                } catch (e) {}
              }
              function schedule() {
                if (!frame) frame = requestAnimationFrame(report);
                clearTimeout(timer);
                timer = setTimeout(report, 500);
              }
              var observer = new MutationObserver(schedule);
              function watch() {
                if (document.documentElement) observer.observe(document.documentElement, { attributes: true });
                if (document.body) observer.observe(document.body, { attributes: true });
                schedule();
              }
              watch();
              document.addEventListener("DOMContentLoaded", watch);
              document.addEventListener("visibilitychange", schedule);
              window.addEventListener("load", schedule);
            })();
        """.trimIndent()
    }
}
