package com.openagentos.core

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import java.util.UUID

enum class ListenerState { OFF, STANDBY, LIVE }

enum class AndroidThemeId(val title: String) {
    AURORA_GLASS("Aurora Glass"),
    NEON_PULSE("Neon Pulse"),
    PURE_MINIMAL("Pure Minimal")
}

data class ChatEntry(
    val id: String = UUID.randomUUID().toString(),
    val role: String,
    val content: String,
    val source: String = "text"
)

data class PendingApprovalUi(
    val requestId: String,
    val toolName: String,
    val reason: String,
    val argsJson: String,
    val untrustedOrigin: Boolean
)

data class OpenAgentUiState(
    val brainHost: String = "10.0.2.2",
    val brainPort: Int = 8420,
    val authToken: String = "change-me-local-dev-token",
    val deviceId: String = "android-companion",
    val connected: Boolean = false,
    val listenerState: ListenerState = ListenerState.STANDBY,
    val audioRms: Float = 0f,
    val isSpeaking: Boolean = false,
    val themeId: AndroidThemeId = AndroidThemeId.AURORA_GLASS,
    val discoveredBrainHost: String? = null,
    val discoveredBrainPort: Int? = null,
    val accessibilityEnabled: Boolean = false,
    val notificationAccessEnabled: Boolean = false,
    val batteryOptimizationIgnored: Boolean = false,
    val messages: List<ChatEntry> = emptyList(),
    val pendingApproval: PendingApprovalUi? = null
)

object AppState {
    private val _state = MutableStateFlow(OpenAgentUiState())
    val state: StateFlow<OpenAgentUiState> = _state.asStateFlow()

    fun update(block: (OpenAgentUiState) -> OpenAgentUiState) {
        _state.update(block)
    }

    fun appendMessage(role: String, content: String, source: String = "text") {
        if (content.isBlank()) return
        _state.update { s ->
            val updated = (s.messages + ChatEntry(role = role, content = content, source = source)).takeLast(40)
            s.copy(messages = updated)
        }
    }

    fun cycleListenerState(): ListenerState {
        val order = ListenerState.entries
        var nextState = ListenerState.OFF
        _state.update { s ->
            nextState = order[(order.indexOf(s.listenerState) + 1) % order.size]
            s.copy(listenerState = nextState)
        }
        return nextState
    }
}
