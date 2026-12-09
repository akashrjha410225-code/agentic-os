package com.openagentos.tiles

import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import com.openagentos.core.AppState
import com.openagentos.core.ListenerState
import com.openagentos.network.BrainWebSocketClient

class ListenerQuickSettingsTile : TileService() {

    override fun onStartListening() {
        super.onStartListening()
        syncTile(AppState.state.value.listenerState)
    }

    override fun onClick() {
        super.onClick()
        val next = AppState.cycleListenerState()
        BrainWebSocketClient.sendVoiceState(next)
        syncTile(next)
    }

    private fun syncTile(state: ListenerState) {
        val tile = qsTile ?: return
        tile.label = "Agent: ${state.name}"
        tile.state = when (state) {
            ListenerState.OFF -> Tile.STATE_INACTIVE
            ListenerState.STANDBY -> Tile.STATE_INACTIVE
            ListenerState.LIVE -> Tile.STATE_ACTIVE
        }
        tile.updateTile()
    }
}
