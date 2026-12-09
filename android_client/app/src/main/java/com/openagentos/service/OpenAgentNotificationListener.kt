package com.openagentos.service

import android.app.RemoteInput
import android.content.Intent
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.openagentos.core.AppState
import com.openagentos.network.BrainWebSocketClient
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

class OpenAgentNotificationListener : NotificationListenerService() {

    companion object {
        @Volatile
        var instance: OpenAgentNotificationListener? = null
            private set

        private data class ReplyActionHandle(
            val action: android.app.Notification.Action,
            val remoteInput: RemoteInput
        )

        private val replyHandles = ConcurrentHashMap<String, ReplyActionHandle>()
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        instance = this
        AppState.update { it.copy(notificationAccessEnabled = true) }
    }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        instance = null
        AppState.update { it.copy(notificationAccessEnabled = false) }
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        val item = sbn ?: return
        val extras = item.notification.extras ?: return
        val title = extras.getCharSequence("android.title")?.toString() ?: ""
        val text = extras.getCharSequence("android.text")?.toString() ?: ""

        // Cache inline reply action if present
        item.notification.actions?.forEach { act ->
            val ri = act.remoteInputs?.firstOrNull()
            if (ri != null) {
                replyHandles[item.key] = ReplyActionHandle(act, ri)
            }
        }

        if (title.isNotBlank() || text.isNotBlank()) {
            BrainWebSocketClient.sendDeviceEvent(
                eventType = "android_notification",
                text = "${item.packageName}: $title — $text",
                extra = JSONObject()
                    .put("key", item.key)
                    .put("package", item.packageName)
                    .put("title", title)
                    .put("body", text)
            )
        }
    }

    fun getActiveNotificationsJson(): JSONObject {
        val list = JSONArray()
        val active = try {
            activeNotifications ?: emptyArray()
        } catch (_: Exception) {
            emptyArray()
        }
        for (sbn in active.take(25)) {
            val extras = sbn.notification.extras
            list.put(
                JSONObject().apply {
                    put("key", sbn.key)
                    put("package", sbn.packageName)
                    put("title", extras?.getCharSequence("android.title")?.toString() ?: "")
                    put("text", extras?.getCharSequence("android.text")?.toString() ?: "")
                    put("can_reply", replyHandles.containsKey(sbn.key))
                }
            )
        }
        return JSONObject().put("count", list.length()).put("notifications", list)
    }

    fun replyToNotification(key: String, replyText: String): JSONObject {
        val handle = replyHandles[key]
            ?: return JSONObject().put("error", "No inline reply action found for key: $key")
        val fillIn = Intent()
        val bundle = Bundle().apply {
            putCharSequence(handle.remoteInput.resultKey, replyText)
        }
        RemoteInput.addResultsToIntent(arrayOf(handle.remoteInput), fillIn, bundle)
        return try {
            handle.action.actionIntent.send(this, 0, fillIn)
            JSONObject().put("status", "replied").put("key", key)
        } catch (e: Exception) {
            JSONObject().put("error", e.message ?: "Failed to send reply")
        }
    }
}
