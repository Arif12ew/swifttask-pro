package com.aiautomation.companion

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    private lateinit var statusText: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val prefs = getSharedPreferences("aap_secure_prefs", MODE_PRIVATE)

        val scroll = ScrollView(this).apply {
            setBackgroundColor(0xFF0A0A0C.toInt())
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 64, 48, 64)
        }

        val header = TextView(this).apply {
            text = "SwiftTask Pro Companion"
            textSize = 22f
            setTextColor(0xFFFFFFFF.toInt())
        }

        val subtitle = TextView(this).apply {
            text = "Pair with your deployed website to train across Phone Home, YouTube & any app while minimized."
            textSize = 13f
            setTextColor(0xFF9CA3AF.toInt())
            setPadding(0, 8, 0, 28)
        }

        val serverInput = EditText(this).apply {
            hint = "Website URL (e.g. https://your-site.onrender.com)"
            setText(prefs.getString("server_url", ""))
            setTextColor(0xFFFFFFFF.toInt())
            setHintTextColor(0xFF6B7280.toInt())
            setBackgroundColor(0xFF14161B.toInt())
            setPadding(28, 24, 28, 24)
        }

        val deviceIdInput = EditText(this).apply {
            hint = "Device ID (e.g. dev_xxxxxx)"
            setText(prefs.getString("device_id", ""))
            setTextColor(0xFFFFFFFF.toInt())
            setHintTextColor(0xFF6B7280.toInt())
            setBackgroundColor(0xFF14161B.toInt())
            setPadding(28, 24, 28, 24)
        }

        val tokenInput = EditText(this).apply {
            hint = "Bearer Device Token (and_...)"
            setText(prefs.getString("device_token", ""))
            setTextColor(0xFFFFFFFF.toInt())
            setHintTextColor(0xFF6B7280.toInt())
            setBackgroundColor(0xFF14161B.toInt())
            setPadding(28, 24, 28, 24)
        }

        statusText = TextView(this).apply {
            textSize = 12f
            setTextColor(0xFF34D399.toInt())
            setPadding(0, 20, 0, 20)
        }

        val saveBtn = Button(this).apply {
            text = "Save Pairing & Request Mic Permission"
            setOnClickListener {
                val srv = serverInput.text.toString().trim().trimEnd('/')
                val devId = deviceIdInput.text.toString().trim()
                val tok = tokenInput.text.toString().trim()
                prefs.edit()
                    .putString("server_url", srv)
                    .putString("device_id", devId)
                    .putString("device_token", tok)
                    .remove("ws_endpoint")
                    .apply()
                requestAudioAndNotificationPermissions()
                refreshStatus()
            }
        }

        val permissionsBtn = Button(this).apply {
            text = "Review Overlay & Accessibility Permissions"
            setOnClickListener {
                startActivity(Intent(this@MainActivity, PermissionDisclosureActivity::class.java))
            }
        }

        val startOrbBtn = Button(this).apply {
            text = "Start Floating AI Assistant (Background Mode)"
            setOnClickListener {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this@MainActivity)) {
                    statusText.text = "Please grant Overlay permission first via Permissions Disclosure."
                    startActivity(Intent(this@MainActivity, PermissionDisclosureActivity::class.java))
                    return@setOnClickListener
                }
                val svc = Intent(this@MainActivity, FloatingAssistantService::class.java)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(svc)
                } else {
                    startService(svc)
                }
                refreshStatus()
            }
        }

        root.addView(header)
        root.addView(subtitle)
        root.addView(serverInput)
        root.addView(deviceIdInput)
        root.addView(tokenInput)
        root.addView(statusText)
        root.addView(saveBtn)
        root.addView(permissionsBtn)
        root.addView(startOrbBtn)
        scroll.addView(root)
        setContentView(scroll)
        refreshStatus()
    }

    override fun onResume() {
        super.onResume()
        refreshStatus()
    }

    private fun requestAudioAndNotificationPermissions() {
        val needed = mutableListOf<String>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.RECORD_AUDIO)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (needed.isNotEmpty()) {
            ActivityCompat.requestPermissions(this, needed.toTypedArray(), 201)
        }
    }

    private fun refreshStatus() {
        val ws = WebSocketSyncClient.buildWsEndpoint(this)
        val hasOverlay = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(this)
        val hasMic = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        val accActive = AutomationAccessibilityService.isServiceRunning
        statusText.text = buildString {
            append(if (ws != null) "Pairing: Saved\n" else "Pairing: Enter Website URL, Device ID & Token from Settings\n")
            append("Mic Permission: ${if (hasMic) "Granted" else "Not Granted"}\n")
            append("Overlay Permission: ${if (hasOverlay) "Granted" else "Required"}\n")
            append("Accessibility Screen Observer: ${if (accActive) "Enabled" else "Enable in Accessibility Settings"}")
        }
    }
}
