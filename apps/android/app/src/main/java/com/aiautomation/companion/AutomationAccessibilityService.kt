package com.aiautomation.companion

import android.accessibilityservice.AccessibilityService
import android.view.accessibility.AccessibilityEvent
import org.json.JSONObject

/**
 * Observes permitted screen changes and accessibility nodes during active Live Training sessions.
 * Respects Permission Center policies and Android security boundaries; never silently captures screens.
 */
class AutomationAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var isLiveTrainingActive: Boolean = false
        var activeSessionId: String? = null
        var syncClient: WebSocketSyncClient? = null
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (!isLiveTrainingActive || event == null) return

        val packageName = event.packageName?.toString() ?: return
        val eventType = AccessibilityEvent.eventTypeToString(event.eventType)
        val nodeText = event.text?.joinToString(" ")?.take(200) ?: ""

        val payload = JSONObject().apply {
            put("sessionId", activeSessionId ?: "")
            put("packageName", packageName)
            put("screen_state", event.className?.toString() ?: "unknown_screen")
            put("action_type", mapEventToUniversalAction(event.eventType))
            put("element_selector", "accessibility:$packageName:${event.contentDescription ?: nodeText}")
            put("timestamp_ms", System.currentTimeMillis())
        }

        syncClient?.sendEvent("training:event", payload.toString())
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
    }
}
