package com.aiautomation.companion

import android.content.Context
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

class WebSocketSyncClient(
    private val wsEndpoint: String,
    private val onStatusChange: ((Boolean) -> Unit)? = null,
    private val onServerEvent: ((event: String, payload: JSONObject) -> Unit)? = null
) {
    private val client = OkHttpClient.Builder()
        .pingInterval(25, TimeUnit.SECONDS)
        .build()

    @Volatile
    private var socket: WebSocket? = null

    @Volatile
    var isConnected: Boolean = false
        private set

    fun connect() {
        val request = Request.Builder().url(wsEndpoint).build()
        socket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                isConnected = true
                onStatusChange?.invoke(true)
                webSocket.send("{\"event\":\"android:heartbeat\"}")
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                try {
                    val obj = JSONObject(text)
                    val event = obj.optString("event", "")
                    val payload = obj.optJSONObject("payload") ?: JSONObject()
                    if (event.isNotEmpty()) {
                        onServerEvent?.invoke(event, payload)
                    }
                } catch (_: Exception) {
                    // Ignore malformed frame safely
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                isConnected = false
                onStatusChange?.invoke(false)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                isConnected = false
                onStatusChange?.invoke(false)
            }
        })
    }

    fun sendEvent(event: String, payload: JSONObject) {
        val envelope = JSONObject().apply {
            put("event", event)
            put("payload", payload)
        }
        socket?.send(envelope.toString())
    }

    fun sendEvent(event: String, payloadJson: String) {
        socket?.send("{\"event\":\"$event\",\"payload\":$payloadJson}")
    }

    fun disconnect() {
        isConnected = false
        socket?.close(1000, "Service stopped")
        socket = null
    }

    companion object {
        fun buildWsEndpoint(context: Context): String? {
            val prefs = context.getSharedPreferences("aap_secure_prefs", Context.MODE_PRIVATE)
            val directWs = prefs.getString("ws_endpoint", null)?.trim()
            if (!directWs.isNullOrEmpty() && (directWs.startsWith("ws://") || directWs.startsWith("wss://"))) {
                return directWs
            }
            val serverUrl = prefs.getString("server_url", null)?.trim()?.trimEnd('/') ?: return null
            val deviceId = prefs.getString("device_id", null)?.trim() ?: return null
            val token = prefs.getString("device_token", null)?.trim() ?: return null
            if (serverUrl.isEmpty() || deviceId.isEmpty() || token.isEmpty()) return null

            val wsBase = when {
                serverUrl.startsWith("https://") -> "wss://" + serverUrl.removePrefix("https://")
                serverUrl.startsWith("http://") -> "ws://" + serverUrl.removePrefix("http://")
                serverUrl.startsWith("wss://") || serverUrl.startsWith("ws://") -> serverUrl
                else -> "wss://$serverUrl"
            }
            val encId = URLEncoder.encode(deviceId, "UTF-8")
            val encToken = URLEncoder.encode(token, "UTF-8")
            return "$wsBase/ws?client=android&deviceId=$encId&token=$encToken"
        }
    }
}
