package io.github.designer9999.landrop.updates

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import androidx.core.content.IntentCompat
import app.tauri.plugin.Invoke
import app.tauri.plugin.PluginManager

/** Android may still require a system confirmation even when self-updates are allowed. */
class UpdateResult : BroadcastReceiver() {
    companion object {
        @Volatile private var pending: Pair<Int, Invoke>? = null

        @Synchronized internal fun waitFor(id: Int, invoke: Invoke) {
            check(pending == null) { "An installation is already in progress" }
            pending = id to invoke
        }

        @Synchronized internal fun clear(id: Int) {
            if (pending?.first == id) pending = null
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        val (id, invoke) = pending ?: return
        if (intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) != id) return
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
                val activity = PluginManager.activity
                if (confirm != null && activity?.hasWindowFocus() == true &&
                    runCatching { activity.startActivity(confirm) }.isSuccess) return
                runCatching { context.packageManager.packageInstaller.abandonSession(id) }
                invoke.reject("Return to LanDrop and approve the update")
            }
            PackageInstaller.STATUS_SUCCESS -> invoke.resolve()
            PackageInstaller.STATUS_FAILURE_ABORTED -> invoke.reject("Update cancelled")
            else -> invoke.reject("Android could not install the update")
        }
        clear(id)
    }
}
