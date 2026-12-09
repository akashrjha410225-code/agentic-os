package com.openagentos.accessibility

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.graphics.Path
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.openagentos.core.AppState
import kotlinx.coroutines.CompletableDeferred
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.ConcurrentHashMap

class AgentAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: AgentAccessibilityService? = null
            private set

        private val cachedBounds = ConcurrentHashMap<Int, Rect>()
        private val cachedNodes = ConcurrentHashMap<Int, AccessibilityNodeInfo>()
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        AppState.update { it.copy(accessibilityEnabled = true) }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Live UI tree is pulled on demand to keep battery/CPU near zero
    }

    override fun onInterrupt() {}

    override fun onDestroy() {
        super.onDestroy()
        instance = null
        cachedBounds.clear()
        cachedNodes.clear()
        AppState.update { it.copy(accessibilityEnabled = false) }
    }

    fun getUiTreeJson(): JSONObject {
        cachedBounds.clear()
        cachedNodes.clear()
        val root = rootInActiveWindow ?: return JSONObject()
            .put("count", 0)
            .put("elements", JSONArray())
            .put("error", "No active window root available")

        val elements = JSONArray()
        var nextId = 0

        fun walk(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > 14 || nextId >= 120) return
            val text = node.text?.toString()?.take(80) ?: ""
            val desc = node.contentDescription?.toString()?.take(80) ?: ""
            val clickable = node.isClickable
            val editable = node.isEditable
            if (text.isNotEmpty() || desc.isNotEmpty() || clickable || editable) {
                val rect = Rect()
                node.getBoundsInScreen(rect)
                val id = nextId++
                cachedBounds[id] = rect
                cachedNodes[id] = node

                elements.put(
                    JSONObject().apply {
                        put("id", id)
                        put("class", node.className?.toString()?.substringAfterLast('.') ?: "View")
                        put("text", text)
                        put("desc", desc)
                        put("clickable", clickable)
                        put("editable", editable)
                        put("bounds", JSONArray(listOf(rect.left, rect.top, rect.right, rect.bottom)))
                    }
                )
            }
            for (i in 0 until node.childCount) {
                walk(node.getChild(i), depth + 1)
            }
        }

        walk(root, 0)
        return JSONObject()
            .put("count", elements.length())
            .put("elements", elements)
    }

    fun tapElement(elementId: Int): JSONObject {
        val node = cachedNodes[elementId]
        if (node != null && node.isClickable && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            return JSONObject().put("status", "tapped").put("element_id", elementId).put("method", "action")
        }
        val rect = cachedBounds[elementId]
            ?: return JSONObject().put("error", "Element $elementId not found in cached UI tree")
        return tapPoint(rect.centerX().toFloat(), rect.centerY().toFloat())
    }

    fun tapPoint(x: Float, y: Float): JSONObject {
        val path = Path().apply { moveTo(x, y) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, 50))
            .build()
        val ok = dispatchGesture(gesture, null, null)
        return JSONObject().put("status", if (ok) "tapped" else "error").put("x", x).put("y", y)
    }

    fun inputText(elementId: Int, text: String): JSONObject {
        val node = cachedNodes[elementId]
            ?: return JSONObject().put("error", "Element $elementId not found")
        node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        val ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        return JSONObject().put("status", if (ok) "typed" else "error").put("element_id", elementId)
    }

    fun swipe(startX: Int, startY: Int, endX: Int, endY: Int, durationMs: Long): JSONObject {
        val path = Path().apply {
            moveTo(startX.toFloat(), startY.toFloat())
            lineTo(endX.toFloat(), endY.toFloat())
        }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, durationMs.coerceIn(50, 2000)))
            .build()
        val ok = dispatchGesture(gesture, null, null)
        return JSONObject().put("status", if (ok) "swiped" else "error")
    }

    fun pressNavKey(key: String): JSONObject {
        val action = when (key.lowercase()) {
            "home" -> GLOBAL_ACTION_HOME
            "back" -> GLOBAL_ACTION_BACK
            "recents" -> GLOBAL_ACTION_RECENTS
            else -> return JSONObject().put("error", "Unknown key: $key")
        }
        val ok = performGlobalAction(action)
        return JSONObject().put("status", if (ok) "pressed" else "error").put("key", key)
    }

    fun launchApp(packageOrName: String): JSONObject {
        val pm = packageManager
        val launchIntent = pm.getLaunchIntentForPackage(packageOrName)
            ?: return JSONObject().put("error", "App package not found: $packageOrName")
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(launchIntent)
        return JSONObject().put("status", "launched").put("package", packageOrName)
    }

    fun sendIntent(action: String, dataUri: String, pkg: String): JSONObject {
        val intent = Intent(action).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (dataUri.isNotBlank()) data = Uri.parse(dataUri)
            if (pkg.isNotBlank()) setPackage(pkg)
        }
        startActivity(intent)
        return JSONObject().put("status", "sent").put("action", action)
    }

    suspend fun captureScreenBase64(): JSONObject {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return JSONObject().put("error", "Screenshot API requires Android 11+ (API 30)")
        }
        val deferred = CompletableDeferred<JSONObject>()
        takeScreenshot(
            Display.DEFAULT_DISPLAY,
            mainExecutor,
            object : TakeScreenshotCallback {
                override fun onSuccess(result: ScreenshotResult) {
                    val bmp = android.graphics.Bitmap.wrapHardwareBuffer(
                        result.hardwareBuffer,
                        result.colorSpace
                    )
                    result.hardwareBuffer.close()
                    if (bmp == null) {
                        deferred.complete(JSONObject().put("error", "Bitmap wrap failed"))
                        return
                    }
                    val baos = ByteArrayOutputStream()
                    bmp.compress(android.graphics.Bitmap.CompressFormat.PNG, 85, baos)
                    val b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
                    deferred.complete(
                        JSONObject()
                            .put("status", "ok")
                            .put("width", bmp.width)
                            .put("height", bmp.height)
                            .put("png_base64", b64)
                    )
                }

                override fun onFailure(errorCode: Int) {
                    deferred.complete(JSONObject().put("error", "Screenshot failed code=$errorCode"))
                }
            }
        )
        return deferred.await()
    }
}
