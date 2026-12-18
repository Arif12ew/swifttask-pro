package com.aiautomation.companion

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

class MainActivity : AppCompatActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(0xFF0A0A0C.toInt())
            setPadding(48, 72, 48, 48)
        }

        val header = TextView(this).apply {
            text = "AI Automation Platform"
            textSize = 22f
            setTextColor(0xFFFFFFFF.toInt())
        }

        val subtitle = TextView(this).apply {
            text = "Android AI Assistant Companion"
            textSize = 13f
            setTextColor(0xFF9CA3AF.toInt())
            setPadding(0, 8, 0, 36)
        }

        val permissionsBtn = Button(this).apply {
            text = "Review Permissions & Disclosure"
            setOnClickListener {
                startActivity(Intent(this@MainActivity, PermissionDisclosureActivity::class.java))
            }
        }

        val startOrbBtn = Button(this).apply {
            text = "Start Floating AI Assistant"
            setOnClickListener {
                val svc = Intent(this@MainActivity, FloatingAssistantService::class.java)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(svc)
                } else {
                    startService(svc)
                }
            }
        }

        root.addView(header)
        root.addView(subtitle)
        root.addView(permissionsBtn)
        root.addView(startOrbBtn)
        setContentView(root)
    }
}
