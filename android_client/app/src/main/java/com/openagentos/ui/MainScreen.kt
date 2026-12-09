package com.openagentos.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.StopCircle
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openagentos.core.AndroidThemeId
import com.openagentos.core.AppState
import com.openagentos.core.PendingApprovalUi
import com.openagentos.network.BrainWebSocketClient

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MainScreen() {
    val ui by AppState.state.collectAsState()
    val palette = LocalOpenAgentColors.current
    val context = LocalContext.current

    var promptInput by remember { mutableStateOf("") }
    var targetDevice by remember { mutableStateOf("laptop") }
    var showSettings by remember { mutableStateOf(false) }

    Scaffold(
        containerColor = palette.bgRoot,
        bottomBar = {
            // One-thumb written/target prompt bar
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .imePadding()
                    .background(palette.bgCard)
                    .border(1.dp, palette.borderHairline, RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp))
                    .padding(horizontal = 12.dp, vertical = 10.dp)
            ) {
                FilterChip(
                    selected = targetDevice == "android",
                    onClick = { targetDevice = if (targetDevice == "laptop") "android" else "laptop" },
                    label = { Text("@$targetDevice", fontSize = 11.sp) }
                )
                Spacer(modifier = Modifier.width(8.dp))
                OutlinedTextField(
                    value = promptInput,
                    onValueChange = { promptInput = it },
                    placeholder = { Text("Ask Brain...", fontSize = 13.sp) },
                    singleLine = true,
                    modifier = Modifier.weight(1f)
                )
                Spacer(modifier = Modifier.width(8.dp))
                IconButton(
                    onClick = {
                        if (promptInput.isNotBlank()) {
                            BrainWebSocketClient.sendPrompt(promptInput, targetDevice)
                            promptInput = ""
                        }
                    },
                    modifier = Modifier
                        .size(44.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(palette.accent)
                ) {
                    Icon(Icons.Default.Send, contentDescription = "Send", tint = Color.White)
                }
            }
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 16.dp, vertical = 12.dp)
        ) {
            // Top Status Pill
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(18.dp))
                    .background(palette.bgCard)
                    .border(1.dp, palette.borderHairline, RoundedCornerShape(18.dp))
                    .padding(horizontal = 14.dp, vertical = 10.dp)
            ) {
                Column {
                    Text("OpenAgentOS", color = palette.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    Text(
                        if (ui.connected) "Connected • ${ui.brainHost}:${ui.brainPort}" else "Reconnecting...",
                        color = if (ui.connected) Color(0xFF34D399) else Color(0xFFFBBF24),
                        fontSize = 11.sp
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = { BrainWebSocketClient.sendPanicStop() }) {
                        Icon(Icons.Default.StopCircle, contentDescription = "STOP ALL", tint = Color(0xFFFB7185))
                    }
                    IconButton(onClick = { showSettings = true }) {
                        Icon(Icons.Default.Settings, contentDescription = "Settings", tint = palette.textPrimary)
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Reactive Voice Orb Card
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(22.dp))
                    .background(palette.bgCard)
                    .border(1.dp, palette.borderHairline, RoundedCornerShape(22.dp))
                    .padding(vertical = 12.dp)
            ) {
                ReactiveVoiceOrb(
                    state = ui.listenerState,
                    rms = ui.audioRms,
                    isSpeaking = ui.isSpeaking,
                    onCycle = {
                        val next = AppState.cycleListenerState()
                        BrainWebSocketClient.sendVoiceState(next)
                    }
                )
            }

            // Tier-2 Approval Card (if pending)
            ui.pendingApproval?.let { req ->
                Spacer(modifier = Modifier.height(12.dp))
                Tier2ApprovalCard(
                    request = req,
                    onApprove = { BrainWebSocketClient.sendApprovalDecision(req.requestId, true) },
                    onDeny = { BrainWebSocketClient.sendApprovalDecision(req.requestId, false) }
                )
            }

            Spacer(modifier = Modifier.height(12.dp))

            // Unified Chat Thread
            LazyColumn(
                verticalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.weight(1f).fillMaxWidth()
            ) {
                items(ui.messages, key = { it.id }) { msg ->
                    val isUser = msg.role == "user"
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(if (isUser) palette.accent.copy(alpha = 0.22f) else palette.bgElevated)
                            .border(1.dp, palette.borderHairline, RoundedCornerShape(16.dp))
                            .padding(12.dp)
                    ) {
                        Text(
                            text = "${msg.role.uppercase()} • ${msg.source}",
                            color = palette.textSecondary,
                            fontSize = 10.sp,
                            fontFamily = FontFamily.Monospace
                        )
                        Spacer(modifier = Modifier.height(3.dp))
                        Text(text = msg.content, color = palette.textPrimary, fontSize = 14.sp)
                    }
                }
            }
        }
    }

    if (showSettings) {
        ModalBottomSheet(
            onDismissRequest = { showSettings = false },
            containerColor = palette.bgElevated
        ) {
            SettingsSheetContent(
                context = context,
                onDismiss = { showSettings = false }
            )
        }
    }
}

@Composable
private fun Tier2ApprovalCard(
    request: PendingApprovalUi,
    onApprove: () -> Unit,
    onDeny: () -> Unit
) {
    val palette = LocalOpenAgentColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(18.dp))
            .background(Color(0x33F59E0B))
            .border(1.dp, Color(0x88F59E0B), RoundedCornerShape(18.dp))
            .padding(14.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.Shield, contentDescription = null, tint = Color(0xFFFBBF24))
            Spacer(modifier = Modifier.width(8.dp))
            Text("Tier-2 Approval: ${request.toolName}", color = palette.textPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
        }
        Spacer(modifier = Modifier.height(4.dp))
        Text(request.reason, color = palette.textSecondary, fontSize = 12.sp)
        if (request.untrustedOrigin) {
            Text(
                "Warning: Originated from <untrusted_data>",
                color = Color(0xFFFB7185),
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold
            )
        }
        Spacer(modifier = Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = onDeny, modifier = Modifier.weight(1f)) {
                Text("Deny", color = Color(0xFFFB7185))
            }
            Button(
                onClick = onApprove,
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF10B981)),
                modifier = Modifier.weight(1f)
            ) {
                Text("Approve", color = Color.White)
            }
        }
    }
}

@Composable
private fun SettingsSheetContent(context: Context, onDismiss: () -> Unit) {
    val ui by AppState.state.collectAsState()
    val palette = LocalOpenAgentColors.current
    var host by remember { mutableStateOf(ui.brainHost) }
    var port by remember { mutableStateOf(ui.brainPort.toString()) }
    var token by remember { mutableStateOf(ui.authToken) }

    Column(modifier = Modifier.fillMaxWidth().padding(18.dp)) {
        Text("Theme & Companion Setup", color = palette.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
        Spacer(modifier = Modifier.height(10.dp))

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            AndroidThemeId.entries.forEach { tid ->
                FilterChip(
                    selected = ui.themeId == tid,
                    onClick = { AppState.update { it.copy(themeId = tid) } },
                    label = { Text(tid.title, fontSize = 11.sp) }
                )
            }
        }

        Spacer(modifier = Modifier.height(12.dp))
        Text("Brain Host (LAN mDNS / WireGuard IP)", color = palette.textSecondary, fontSize = 12.sp)
        OutlinedTextField(value = host, onValueChange = { host = it }, singleLine = true, modifier = Modifier.fillMaxWidth())
        Spacer(modifier = Modifier.height(6.dp))
        OutlinedTextField(value = port, onValueChange = { port = it }, singleLine = true, label = { Text("Port") }, modifier = Modifier.fillMaxWidth())
        Spacer(modifier = Modifier.height(6.dp))
        OutlinedTextField(value = token, onValueChange = { token = it }, singleLine = true, label = { Text("OPENAGENT_TOKEN") }, modifier = Modifier.fillMaxWidth())
        Spacer(modifier = Modifier.height(8.dp))
        Button(
            onClick = {
                AppState.update {
                    it.copy(
                        brainHost = host.trim(),
                        brainPort = port.toIntOrNull() ?: 8420,
                        authToken = token.trim()
                    )
                }
                BrainWebSocketClient.reconnectNow()
                onDismiss()
            },
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("Save & Reconnect")
        }

        Spacer(modifier = Modifier.height(12.dp))
        Text("Required Android Permissions", color = palette.textSecondary, fontSize = 12.sp)
        Spacer(modifier = Modifier.height(6.dp))

        PermissionLink("Enable Accessibility Service (${if (ui.accessibilityEnabled) "ON" else "OFF"})") {
            context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        PermissionLink("Enable Notification Access (${if (ui.notificationAccessEnabled) "ON" else "OFF"})") {
            context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        PermissionLink("Disable OEM Battery Optimization (Unrestricted)") {
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
            val pkg = context.packageName
            if (pm != null && !pm.isIgnoringBatteryOptimizations(pkg)) {
                context.startActivity(
                    Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$pkg"))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
            } else {
                context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
        }
        Spacer(modifier = Modifier.height(18.dp))
    }
}

@Composable
private fun PermissionLink(label: String, onClick: () -> Unit) {
    val palette = LocalOpenAgentColors.current
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(palette.bgCard)
            .border(1.dp, palette.borderHairline, RoundedCornerShape(12.dp))
            .clickable { onClick() }
            .padding(horizontal = 12.dp, vertical = 10.dp)
    ) {
        Text(label, color = palette.textPrimary, fontSize = 12.sp)
    }
}
