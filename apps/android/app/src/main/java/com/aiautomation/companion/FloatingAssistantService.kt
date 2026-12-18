package com.aiautomation.companion

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.PixelFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.util.Locale

/**
 * Floating draggable orb + expandable overlay panel working across Phone Home, YouTube, and any app.
 * Streams live Accessibility steps and spoken Bengali/English Q&A to the server even when browser is minimized.
 */
class FloatingAssistantService : Service() {

    private lateinit var windowManager: WindowManager
    private val mainHandler = Handler(Looper.getMainLooper())
    private var orbView: View? = null
    private var panelView: View? = null
    private var statusView: TextView? = null
    private var replyView: TextView? = null
    private var trainToggleBtn: Button? = null
    private var micBtn: Button? = null

    private var wsClient: WebSocketSyncClient? = null
    private var tts: TextToSpeech? = null
    private var ttsReady: Boolean = false
    private var speechRecognizer: SpeechRecognizer? = null
    private var isListening: Boolean = false
    private var wsOnline: Boolean = false
    private var latestReplyText: String = "হ্যাঁ, আমি প্রস্তুত। লাইভ ট্রেনিং চালু করে কথা বলুন।"

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        startForegroundNotification()
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        attachFloatingOrb()

        tts = TextToSpeech(this) { status ->
            if (status == TextToSpeech.SUCCESS) {
                val bnLocale = Locale("bn", "BD")
                val res = tts?.setLanguage(bnLocale)
                if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                    tts?.setLanguage(Locale.US)
                }
                ttsReady = true
            }
        }

        val wsUrl = WebSocketSyncClient.buildWsEndpoint(this)
        if (!wsUrl.isNullOrBlank()) {
            wsClient = WebSocketSyncClient(
                wsEndpoint = wsUrl,
                onStatusChange = { connected ->
                    wsOnline = connected
                    mainHandler.post { updatePanelTexts() }
                },
                onServerEvent = { event, payload ->
                    mainHandler.post { handleServerEvent(event, payload) }
                }
            )
            wsClient?.connect()
            AutomationAccessibilityService.syncClient = wsClient
        }
    }

    private fun handleServerEvent(event: String, payload: JSONObject) {
        when (event) {
            "training:started" -> {
                val sid = payload.optString("sessionId", "")
                if (sid.isNotEmpty()) {
                    AutomationAccessibilityService.activeSessionId = sid
                    AutomationAccessibilityService.isLiveTrainingActive = true
                    latestReplyText = "লাইভ ট্রেনিং শুরু হয়েছে। এখন যেকোনো অ্যাপে গিয়ে কাজ দেখান ও বলুন।"
                    speakReply(latestReplyText)
                    updatePanelTexts()
                }
            }
            "training:stopped" -> {
                AutomationAccessibilityService.isLiveTrainingActive = false
                latestReplyText = "ট্রেনিং রেকর্ড বন্ধ হয়েছে। ওয়েবসাইটে গিয়ে সেভ/কম্পাইল করতে পারেন।"
                speakReply(latestReplyText)
                updatePanelTexts()
            }
            "assistant:reply" -> {
                val reply = payload.optString("reply", "").ifEmpty { "উত্তর পাওয়া গেছে।" }
                latestReplyText = reply
                speakReply(reply)
                updatePanelTexts()
            }
        }
    }

    private fun speakReply(text: String) {
        if (ttsReady && text.isNotBlank()) {
            tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "aap_reply_${System.currentTimeMillis()}")
        }
    }

    private fun startForegroundNotification() {
        val channelId = "aap_assistant_channel"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                channelId,
                "SwiftTask Assistant Companion",
                NotificationManager.IMPORTANCE_LOW
            )
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
        val notification = Notification.Builder(this, channelId)
            .setContentTitle("SwiftTask AI Companion Active")
            .setContentText("Floating orb ready across phone screens")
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
            text = "AI"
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
            statusView = null
            replyView = null
            trainToggleBtn = null
            micBtn = null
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
            setPadding(32, 28, 32, 32)
        }

        statusView = TextView(this).apply {
            textSize = 12f
            setTextColor(0xFF9CA3AF.toInt())
            setPadding(0, 0, 0, 12)
        }

        replyView = TextView(this).apply {
            textSize = 13f
            setTextColor(0xFFFFFFFF.toInt())
            setBackgroundColor(0xFF1B1E26.toInt())
            setPadding(24, 20, 24, 20)
        }

        trainToggleBtn = Button(this).apply {
            setOnClickListener {
                if (AutomationAccessibilityService.isLiveTrainingActive) {
                    AutomationAccessibilityService.isLiveTrainingActive = false
                    wsClient?.sendEvent("training:stop", JSONObject().apply {
                        put("sessionId", AutomationAccessibilityService.activeSessionId ?: "")
                    })
                    updatePanelTexts()
                } else {
                    AutomationAccessibilityService.isLiveTrainingActive = true
                    wsClient?.sendEvent("training:start", JSONObject().apply {
                        put("name", "Phone Live Training")
                        put("target_app", "Phone Home / All Apps")
                        put("target_platform", "phone_screen")
                    })
                    updatePanelTexts()
                }
            }
        }

        micBtn = Button(this).apply {
            setOnClickListener { toggleVoiceQuestion() }
        }

        val understandBtn = Button(this).apply {
            text = "Ask: তুমি কি বুঝতে পেরেছ?"
            setBackgroundColor(0xFF065F46.toInt())
            setTextColor(0xFFFFFFFF.toInt())
            setOnClickListener {
                sendVoiceQuestionToServer("তুমি কি বুঝতে পেরেছ?")
            }
        }

        val emergencyBtn = Button(this).apply {
            text = "Emergency Stop"
            setBackgroundColor(0xFFDC2626.toInt())
            setTextColor(0xFFFFFFFF.toInt())
            setOnClickListener {
                AutomationAccessibilityService.isLiveTrainingActive = false
                wsClient?.sendEvent("emergency_stop", "{\"active\":true}")
                speakReply("Emergency stop activated.")
                updatePanelTexts()
            }
        }

        val closeBtn = Button(this).apply {
            text = "Minimize Assistant"
            setOnClickListener { toggleExpandedPanel() }
        }

        panel.addView(statusView)
        panel.addView(replyView)
        panel.addView(trainToggleBtn)
        panel.addView(micBtn)
        panel.addView(understandBtn)
        panel.addView(emergencyBtn)
        panel.addView(closeBtn)

        panelView = panel
        windowManager.addView(panel, panelParams)
        updatePanelTexts()
    }

    private fun updatePanelTexts() {
        val trainingOn = AutomationAccessibilityService.isLiveTrainingActive
        statusView?.text = "Server: ${if (wsOnline) "Connected" else "Offline/Unpaired"} | Screen: ${AutomationAccessibilityService.lastObservedPackage} | Live Training: ${if (trainingOn) "ON" else "OFF"}"
        replyView?.text = latestReplyText
        trainToggleBtn?.text = if (trainingOn) "Stop Live Training" else "Start Live Training (All Apps)"
        micBtn?.text = if (isListening) "Listening... (Tap to Stop)" else "Speak Instruction or Question (BN)"
    }

    private fun toggleVoiceQuestion() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            latestReplyText = "মাইক্রোফোন অনুমতি দেওয়া নেই। অ্যাপ খুলে Mic Permission দিন।"
            speakReply(latestReplyText)
            updatePanelTexts()
            return
        }
        if (isListening) {
            speechRecognizer?.stopListening()
            isListening = false
            updatePanelTexts()
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            latestReplyText = "এই ফোনে Google Speech Recognition সার্ভিস পাওয়া যায়নি।"
            speakReply(latestReplyText)
            updatePanelTexts()
            return
        }

        mainHandler.post {
            speechRecognizer?.destroy()
            speechRecognizer = SpeechRecognizer.createSpeechRecognizer(this).apply {
                setRecognitionListener(object : RecognitionListener {
                    override fun onReadyForSpeech(params: Bundle?) {
                        isListening = true
                        latestReplyText = "শুনছি... কথা বলুন।"
                        updatePanelTexts()
                    }
                    override fun onBeginningOfSpeech() {}
                    override fun onRmsChanged(rmsdB: Float) {}
                    override fun onBufferReceived(buffer: ByteArray?) {}
                    override fun onEndOfSpeech() {
                        isListening = false
                        updatePanelTexts()
                    }
                    override fun onError(error: Int) {
                        isListening = false
                        latestReplyText = "ভয়েস বুঝতে সমস্যা হয়েছে (code $error)। আবার চেষ্টা করুন।"
                        updatePanelTexts()
                    }
                    override fun onResults(results: Bundle?) {
                        isListening = false
                        val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        val spoken = matches?.firstOrNull()?.trim() ?: ""
                        if (spoken.isNotEmpty()) {
                            sendVoiceQuestionToServer(spoken)
                        } else {
                            latestReplyText = "কোনো কথা পাওয়া যায়নি।"
                        }
                        updatePanelTexts()
                    }
                    override fun onPartialResults(partialResults: Bundle?) {}
                    override fun onEvent(eventType: Int, params: Bundle?) {}
                })
            }
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "bn-BD")
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            }
            speechRecognizer?.startListening(intent)
        }
    }

    private fun sendVoiceQuestionToServer(spokenText: String) {
        if (!wsOnline) {
            latestReplyText = "সার্ভার কানেক্টেড নেই। আগে অ্যাপের Main Screen-এ Website URL ও Device Token সেভ করুন।"
            speakReply(latestReplyText)
            updatePanelTexts()
            return
        }
        if (AutomationAccessibilityService.isLiveTrainingActive) {
            wsClient?.sendEvent("training:event", JSONObject().apply {
                put("sessionId", AutomationAccessibilityService.activeSessionId ?: "")
                put("packageName", AutomationAccessibilityService.lastObservedPackage)
                put("screen_state", AutomationAccessibilityService.lastObservedScreen)
                put("action_type", "navigation")
                put("spoken_instruction", spokenText)
                put("timestamp_ms", System.currentTimeMillis())
            })
        }
        wsClient?.sendEvent("assistant:ask", JSONObject().apply {
            put("sessionId", AutomationAccessibilityService.activeSessionId ?: "")
            put("question", spokenText)
            put("screen_context", AutomationAccessibilityService.lastObservedScreen)
            put("preferred_lang", "bn-BD")
        })
        latestReplyText = "আপনি বলেছেন: \"$spokenText\" (উত্তর আসছে...)"
        updatePanelTexts()
    }

    override fun onDestroy() {
        mainHandler.post { speechRecognizer?.destroy() }
        tts?.stop()
        tts?.shutdown()
        AutomationAccessibilityService.isLiveTrainingActive = false
        AutomationAccessibilityService.syncClient = null
        wsClient?.disconnect()
        orbView?.let { windowManager.removeView(it) }
        panelView?.let { windowManager.removeView(it) }
        super.onDestroy()
    }
}
