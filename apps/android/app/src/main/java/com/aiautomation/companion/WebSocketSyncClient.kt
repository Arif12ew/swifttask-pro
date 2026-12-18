package com.aiautomation.companion

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit

class WebSocketSyncClient(private val wsEndpoint: String) {
    private val client = OkHttpClient.Builder()
        .pingInterval(25, TimeUnit.SECONDS)
        .build()

    private var socket: WebSocket? = null

    fun connect() {
        val request = Request.Builder().url(wsEndpoint).build()
        socket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send("{\"event\":\"android:heartbeat\"}")
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                // Dispatch incoming task approvals & emergency stop frames to FloatingAssistantService
            }
        })
    }

    fun sendEvent(event: String, payloadJson: String) {
        socket?.send("{\"event\":\"$event\",\"payload\":$payloadJson}")
    }

    fun disconnect() {
        socket?.close(1000, "Service stopped")
    }
}
