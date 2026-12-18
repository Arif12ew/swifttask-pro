package com.aiautomation.companion

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

/**
 * Explicit disclosure screen explaining why Overlay, Accessibility, Microphone,
 * and MediaProjection permissions are requested before activating any service.
 */
class PermissionDisclosureActivity : AppCompatActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(0xFF0A0A0C.toInt())
            setPadding(48, 64, 48, 48)
        }

        val title = TextView(this).apply {
            text = "Companion Permissions Disclosure"
            textSize = 20f
            setTextColor(0xFFFFFFFF.toInt())
        }

        val explanation = TextView(this).apply {
            text = """
                1. Display Over Other Apps: Shows the compact monochrome floating AI orb.
                2. Accessibility Service: Observes permitted UI nodes during Live Training only.
                3. Microphone: Used strictly when Push-to-Talk or Live Training voice notes are active.
                4. Screen Capture (MediaProjection): Activated only with explicit confirmation per training session.
            """.trimIndent()
            textSize = 14f
            setTextColor(0xFFD1D5DB.toInt())
            setPadding(0, 24, 0, 32)
        }

        val overlayBtn = Button(this).apply {
            text = "Grant Overlay Permission"
            setOnClickListener {
                startActivity(
                    Intent(
                        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:$packageName")
                    )
                )
            }
        }

        val accessibilityBtn = Button(this).apply {
            text = "Open Accessibility Settings"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            }
        }

        layout.addView(title)
        layout.addView(explanation)
        layout.addView(overlayBtn)
        layout.addView(accessibilityBtn)
        setContentView(layout)
    }
}
