package com.aiautomation.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.graphics.PixelFormat
import android.os.Build
import android.os.IBinder
import android.view.Gravity
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout

/**
 * Compact monochrome floating orb + expandable assistant panel (Chat, Voice, Tasks, Tools, Permissions).
 * Never runs screen capture or microphone silently without explicit user disclosure & Permission Center checks.
 */
class FloatingAssistantService : Service() {

    private lateinit var windowManager: WindowManager
    private var orbView: View? = null
    private var panelView: View? = null
    private var wsClient: WebSocketSyncClient? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        startForegroundNotification()
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        attachFloatingOrb()

        val prefs = getSharedPreferences("aap_secure_prefs", MODE_PRIVATE)
        val wsUrl = prefs.getString("ws_endpoint", null)
        if (!wsUrl.isNullOrBlank()) {
            wsClient = WebSocketSyncClient(wsUrl)
            wsClient?.connect()
        }
    }

    private fun startForegroundNotification() {
        val channelId = "aap_assistant_channel"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                channelId,
                "AI Assistant Companion",
                NotificationManager.IMPORTANCE_LOW
            )
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
        val notification = Notification.Builder(this, channelId)
            .setContentTitle("AI Automation Assistant")
            .setContentText("Floating orb active · Supervised mode")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .build()
        startForeground(101, notification)
    }

    private fun attachFloatingOrb() {
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            else
                WindowManager.LayoutParams.TYPE_PHONE,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = 24
            y = 260
        }

        val container = LinearLayout(this).apply {
            setPadding(12, 12, 12, 12)
        }
        val orbButton = Button(this).apply {
            text = "A"
            setBackgroundColor(0xFF121317.toInt())
            setTextColor(0xFFFFFFFF.toInt())
            setOnClickListener { toggleExpandedPanel() }
        }
        container.addView(orbButton)

        var initialX = 0
        var initialY = 0
        var touchX = 0f
        var touchY = 0f

        orbButton.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    initialX = params.x
                    initialY = params.y
                    touchX = event.rawX
                    touchY = event.rawY
                    false
                }
                MotionEvent.ACTION_MOVE -> {
                    params.x = initialX - (event.rawX - touchX).toInt()
                    params.y = initialY + (event.rawY - touchY).toInt()
                    windowManager.updateViewLayout(container, params)
                    true
                }
                else -> false
            }
        }

        orbView = container
        windowManager.addView(container, params)
    }

    private fun toggleExpandedPanel() {
        if (panelView != null) {
            windowManager.removeView(panelView)
            panelView = null
            return
        }
        val panelParams = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            else
                WindowManager.LayoutParams.TYPE_PHONE,
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.BOTTOM
        }

        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(0xFF121317.toInt())
            setPadding(32, 32, 32, 32)
        }

        val emergencyBtn = Button(this).apply {
            text = "Emergency Stop"
            setBackgroundColor(0xFFDC2626.toInt())
            setTextColor(0xFFFFFFFF.toInt())
            setOnClickListener {
                wsClient?.sendEvent("emergency_stop", "{\"active\":true}")
            }
        }
        val closeBtn = Button(this).apply {
            text = "Minimize Assistant"
            setOnClickListener { toggleExpandedPanel() }
        }
        panel.addView(emergencyBtn)
        panel.addView(closeBtn)

        panelView = panel
        windowManager.addView(panel, panelParams)
    }

    override fun onDestroy() {
        wsClient?.disconnect()
        orbView?.let { windowManager.removeView(it) }
        panelView?.let { windowManager.removeView(it) }
        super.onDestroy()
    }
}
