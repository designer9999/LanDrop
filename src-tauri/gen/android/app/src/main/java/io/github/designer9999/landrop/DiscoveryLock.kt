package io.github.designer9999.landrop

import android.content.Context
import android.net.wifi.WifiManager
import android.util.Log

/**
 * Wi-Fi filters out multicast frames for apps that hold no MulticastLock, which silences mDNS
 * discovery. The visible activity and the foreground service both need the lock and either can
 * outlive the other, so it is held for as long as at least one of them asks for it.
 */
internal object DiscoveryLock {
    private const val TAG = "LanDropMdnsLock"
    private val holders = HashSet<String>()
    private var lock: WifiManager.MulticastLock? = null

    @Synchronized
    fun acquire(context: Context, holder: String) {
        holders.add(holder)
        if (lock?.isHeld == true) return
        try {
            val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                ?: return
            lock = wifi.createMulticastLock(TAG).apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (e: RuntimeException) {
            // Discovery still has its unicast paths; the next acquire tries again.
            Log.w(TAG, "Multicast lock unavailable", e)
            lock = null
        }
    }

    @Synchronized
    fun release(holder: String) {
        holders.remove(holder)
        if (holders.isNotEmpty()) return
        try {
            lock?.takeIf { it.isHeld }?.release()
        } catch (e: RuntimeException) {
            Log.w(TAG, "Multicast lock release failed", e)
        }
        lock = null
    }
}
