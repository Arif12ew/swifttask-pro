package com.aiautomation.companion

import android.accessibilityservice.AccessibilityService
import android.view.accessibility.AccessibilityEvent
import org.json.JSONObject

/**
 * Observes permitted screen changes and accessibility nodes across Phone Home, YouTube, Instagram,
 * or any phone app during active Live Training sessions.
 * Respects Permission Center policies and Android security boundaries; never silently captures screens.
 */
class AutomationAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var isServiceRunning: Boolean = false

        @Volatile
        var isLiveTrainingActive: Boolean = false

        @Volatile
        var activeSessionId: String? = null

        @Volatile
        var lastObservedPackage: String = "android.home"

        @Volatile
        var lastObservedScreen: String = "phone_home_screen"

        @Volatile
        var syncClient: WebSocketSyncClient? = null
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        isServiceRunning = true
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        val pkg = event.packageName?.toString() ?: return
        if (pkg == packageName) return // Do not record taps on our own floating orb controls

        val screenClass = event.className?.toString()?.substringAfterLast('.') ?: "phone_screen"
        lastObservedPackage = pkg
        lastObservedScreen = "$pkg:$screenClass"

        if (!isLiveTrainingActive) return

        val nodeText = event.text?.joinToString(" ")?.take(180) ?: ""
        val label = event.contentDescription?.toString()?.take(120) ?: nodeText

        val payload = JSONObject().apply {
            put("sessionId", activeSessionId ?: "")
            put("packageName", pkg)
            put("screen_state", lastObservedScreen)
            put("action_type", mapEventToUniversalAction(event.eventType))
            put("element_selector", "accessibility:$pkg:${label.ifEmpty { screenClass }}")
            put("timestamp_ms", System.currentTimeMillis())
        }

        syncClient?.sendEvent("training:event", payload)
    }

    private fun mapEventToUniversalAction(type: Int): String {
        return when (type) {
            AccessibilityEvent.TYPE_VIEW_CLICKED -> "element_recognition"
            AccessibilityEvent.TYPE_VIEW_SCROLLED -> "scroll"
            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> "text_entry"
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> "navigation"
            else -> "screen_state_detection"
        }
    }

    override fun onInterrupt() {
        isLiveTrainingActive = false
        isServiceRunning = false
    }

    override fun onDestroy() {
        isLiveTrainingActive = false
        isServiceRunning = false
        super.onDestroy()
    }
}
