package io.github.designer9999.landrop

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/**
 * Keeps the process, and with it LAN discovery and transfers, alive while the app is in use but
 * not on screen.
 *
 * Foreground service type: `connectedDevice`, which Android defines as "interactions with
 * external devices that require a Bluetooth, NFC, IR, USB, or network connection". That is what
 * this service does: it keeps the phone reachable by, and exchanging messages and files with,
 * the user's other devices over the local network. Its Android 14+ prerequisite is met by the
 * CHANGE_WIFI_MULTICAST_STATE permission the app already needs for mDNS. A Google Play listing
 * would have to declare this use of the type in the Play Console.
 *
 * Types deliberately not used:
 * - `dataSync` is budgeted to six hours per day from Android 15, after which the system stops
 *   the service and refuses to start it again; listening for peers is not a bounded sync.
 * - `shortService` ends after about three minutes.
 * - `specialUse` is reserved for work no other type covers, which is not the case here.
 *
 * The service only ever starts from the visible activity (see [start]) and is not sticky: the
 * networking lives in the Rust runtime, which starts with the activity, so a service recreated
 * on its own after process death would show "listening" with nothing behind it.
 */
class LanDropForegroundService : Service() {
    private var inForeground = false

    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopListening()
            return START_NOT_STICKY
        }
        if (!inForeground && !enterForeground()) {
            stopSelf()
            return START_NOT_STICKY
        }
        DiscoveryLock.acquire(this, LOCK_HOLDER)
        return START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Swiping the app away ends the session. Without this the service, its notification and
        // the multicast lock would outlive the task they belong to.
        stopListening()
        super.onTaskRemoved(rootIntent)
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        // connectedDevice has no time budget today. Should a platform release add one, the
        // service must stop promptly; the activity starts it again the next time it is resumed.
        stopListening()
    }

    override fun onDestroy() {
        DiscoveryLock.release(LOCK_HOLDER)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun enterForeground(): Boolean = try {
        // Service types exist from Android 10; older releases take none.
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, buildNotification(), type)
        inForeground = true
        true
    } catch (e: RuntimeException) {
        // Android 12+ refuses when the app is not allowed to start a foreground service right
        // now; Android 14+ refuses when the type's permission or prerequisite is missing.
        Log.w(TAG, "Unable to enter the foreground", e)
        false
    }

    private fun stopListening() {
        inForeground = false
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun buildNotification(): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val open = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val stop = PendingIntent.getService(
            this,
            1,
            Intent(this, LanDropForegroundService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_landrop)
            .setContentTitle(getString(R.string.listening_notification_title))
            .setContentText(getString(R.string.listening_notification_text))
            .setContentIntent(open)
            .addAction(0, getString(R.string.listening_notification_stop), stop)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .build()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.listening_channel_name),
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = getString(R.string.listening_channel_description)
            lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        }
        manager.createNotificationChannel(channel)
    }

    companion object {
        private const val TAG = "LanDropService"
        private const val LOCK_HOLDER = "service"
        private const val ACTION_STOP = "io.github.designer9999.landrop.action.STOP_LISTENING"

        // Version the channel so upgraded installs receive the new privacy setting;
        // Android keeps most settings of an already-created channel unchanged.
        private const val CHANNEL_ID = "landrop-background-v2"
        private const val NOTIFICATION_ID = 29171

        /**
         * Starts the service, or does nothing if it is already running. Call only while an
         * activity is resumed: Android does not let a background app start a service, and a
         * plain start followed by [ServiceCompat.startForeground] cannot crash the app the way
         * a missed `startForegroundService` deadline does.
         */
        fun start(context: Context) {
            try {
                context.startService(Intent(context, LanDropForegroundService::class.java))
            } catch (e: RuntimeException) {
                Log.w(TAG, "Unable to start", e)
            }
        }
    }
}
