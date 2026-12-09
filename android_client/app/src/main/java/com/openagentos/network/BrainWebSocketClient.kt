package com.openagentos.network

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import com.openagentos.accessibility.AgentAccessibilityService
import com.openagentos.core.AppState
import com.openagentos.core.ListenerState
import com.openagentos.core.PendingApprovalUi
import com.openagentos.service.OpenAgentNotificationListener
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit

object BrainWebSocketClient {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val client = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    @Volatile
    private var webSocket: WebSocket? = null
    @Volatile
    private var appContext: Context? = null
    @Volatile
    private var started = false

    fun connect(context: Context) {
        appContext = context.applicationContext
        if (started) return
        started = true
        scope.launch { reconnectLoop() }
    }

    fun reconnectNow() {
        webSocket?.close(1000, "Reconnecting")
        webSocket = null
    }

    private suspend fun reconnectLoop() {
        while (started) {
            if (webSocket == null) {
                openSocket()
            }
            delay(3000)
        }
    }

    private fun openSocket() {
        val st = AppState.state.value
        val url = "ws://${st.brainHost}:${st.brainPort}/ws?token=${st.authToken}"
        val req = Request.Builder().url(url).build()

        webSocket = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(ws: WebSocket, response: Response) {
                AppState.update { it.copy(connected = true) }
                sendEnvelope(
                    "device_register",
                    JSONObject().apply {
                        put("device_id", st.deviceId)
                        put("device_type", "android")
                        put("name", "Android Companion")
                        put("capabilities", JSONArray(listOf("accessibility", "notifications", "voice", "tile")))
                    }
                )
            }

            override fun onMessage(ws: WebSocket, text: String) {
                handleMessage(text)
            }

            override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                webSocket = null
                AppState.update { it.copy(connected = false) }
            }

            override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                webSocket = null
                AppState.update { it.copy(connected = false) }
            }
        })
    }

    private fun handleMessage(raw: String) {
        val env = try {
            JSONObject(raw)
        } catch (_: Exception) {
            return
        }
        val type = env.optString("type")
        val payload = env.optJSONObject("payload") ?: JSONObject()

        when (type) {
            "voice_state" -> {
                val next = runCatching { ListenerState.valueOf(payload.optString("state", "OFF")) }
                    .getOrDefault(ListenerState.OFF)
                AppState.update { it.copy(listenerState = next) }
            }

            "audio_rms" -> {
                val rms = payload.optDouble("rms", 0.0).toFloat()
                val speaking = payload.optBoolean("speaking", false)
                AppState.update { it.copy(audioRms = rms, isSpeaking = speaking) }
            }

            "response" -> {
                val reply = payload.optString("reply")
                AppState.appendMessage("assistant", reply, source = "brain")
            }

            "approval_request" -> {
                AppState.update {
                    it.copy(
                        pendingApproval = PendingApprovalUi(
                            requestId = payload.optString("request_id"),
                            toolName = payload.optString("tool_name"),
                            reason = payload.optString("reason"),
                            argsJson = payload.optJSONObject("args")?.toString(2) ?: "{}",
                            untrustedOrigin = payload.optBoolean("untrusted_origin", false)
                        )
                    )
                }
            }

            "panic_stop" -> {
                AppState.update {
                    it.copy(listenerState = ListenerState.OFF, pendingApproval = null, audioRms = 0f)
                }
                AppState.appendMessage("system", "PANIC STOP activated — listener OFF.", source = "system")
            }

            "device_command" -> {
                val reqId = env.optString("id")
                val cmd = payload.optString("command")
                val args = payload.optJSONObject("args") ?: JSONObject()
                scope.launch {
                    val result = executeDeviceCommand(cmd, args)
                    result.put("request_id", reqId)
                    sendEnvelope("device_result", result)
                }
            }
        }
    }

    private suspend fun executeDeviceCommand(command: String, args: JSONObject): JSONObject {
        val acc = AgentAccessibilityService.instance
        val notif = OpenAgentNotificationListener.instance
        return when (command) {
            "get_ui_tree" -> acc?.getUiTreeJson()
                ?: JSONObject().put("error", "AccessibilityService is not enabled")
            "tap_element" -> acc?.tapElement(args.optInt("element_id", -1))
                ?: JSONObject().put("error", "AccessibilityService is not enabled")
            "input_text" -> acc?.inputText(args.optInt("element_id", -1), args.optString("text"))
                ?: JSONObject().put("error", "AccessibilityService is not enabled")
            "swipe" -> acc?.swipe(
                args.optInt("start_x"),
                args.optInt("start_y"),
                args.optInt("end_x"),
                args.optInt("end_y"),
                args.optLong("duration_ms", 300)
            ) ?: JSONObject().put("error", "AccessibilityService is not enabled")
            "press_key" -> acc?.pressNavKey(args.optString("key", "back"))
                ?: JSONObject().put("error", "AccessibilityService is not enabled")
            "launch_app" -> acc?.launchApp(args.optString("package_or_name"))
                ?: JSONObject().put("error", "AccessibilityService is not enabled")
            "send_intent" -> acc?.sendIntent(
                args.optString("action"),
                args.optString("data_uri"),
                args.optString("package")
            ) ?: JSONObject().put("error", "AccessibilityService is not enabled")
            "take_screen_som" -> acc?.captureScreenBase64()
                ?: JSONObject().put("error", "AccessibilityService is not enabled")
            "get_notifications" -> notif?.getActiveNotificationsJson()
                ?: JSONObject().put("error", "NotificationListenerService is not enabled")
            "reply_notification" -> notif?.replyToNotification(
                args.optString("notification_key"),
                args.optString("reply_text")
            ) ?: JSONObject().put("error", "NotificationListenerService is not enabled")
            "get_device_status" -> getDeviceStatusJson()
            else -> JSONObject().put("error", "Unsupported device command: $command")
        }
    }

    private fun getDeviceStatusJson(): JSONObject {
        val ctx = appContext
        val battLevel = if (ctx != null) {
            val intent = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            val lvl = intent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
            val scale = intent?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
            if (lvl >= 0 && scale > 0) (lvl * 100) / scale else -1
        } else -1

        val st = AppState.state.value
        return JSONObject().apply {
            put("battery_percent", battLevel)
            put("listener_state", st.listenerState.name)
            put("accessibility_enabled", st.accessibilityEnabled)
            put("notification_access_enabled", st.notificationAccessEnabled)
        }
    }

    fun sendPrompt(text: String, targetDevice: String = "laptop") {
        val clean = text.trim()
        if (clean.isEmpty()) return
        AppState.appendMessage("user", clean, source = "text")
        sendEnvelope(
            "prompt",
            JSONObject().apply {
                put("text", clean)
                put("session_id", "default")
                put("source", "text")
                put("target_device", targetDevice)
                put("mode", "auto")
            }
        )
    }

    fun sendVoiceState(state: ListenerState) {
        AppState.update { it.copy(listenerState = state) }
        sendEnvelope("voice_state", JSONObject().put("state", state.name))
    }

    fun sendApprovalDecision(requestId: String, approved: Boolean) {
        sendEnvelope(
            "approval_response",
            JSONObject().apply {
                put("request_id", requestId)
                put("approved", approved)
                put("decided_by", "android-ui")
            }
        )
        AppState.update { it.copy(pendingApproval = null) }
    }

    fun sendPanicStop() {
        sendEnvelope("panic_stop", JSONObject())
        AppState.update { it.copy(listenerState = ListenerState.OFF, pendingApproval = null) }
    }

    fun sendDeviceEvent(eventType: String, text: String, extra: JSONObject = JSONObject()) {
        sendEnvelope(
            "device_event",
            JSONObject().apply {
                put("event_type", eventType)
                put("text", text)
                put("extra", extra)
            }
        )
    }

    private fun sendEnvelope(type: String, payload: JSONObject) {
        val env = JSONObject().apply {
            put("id", UUID.randomUUID().toString())
            put("type", type)
            put("device_id", AppState.state.value.deviceId)
            put("payload", payload)
        }
        webSocket?.send(env.toString())
    }
}
