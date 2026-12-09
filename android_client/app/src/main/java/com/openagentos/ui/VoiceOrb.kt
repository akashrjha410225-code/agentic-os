package com.openagentos.ui

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.GraphicEq
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.MicOff
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openagentos.core.ListenerState

@Composable
fun ReactiveVoiceOrb(
    state: ListenerState,
    rms: Float,
    isSpeaking: Boolean,
    onCycle: () -> Unit
) {
    val palette = LocalOpenAgentColors.current
    val targetScale = if (state == ListenerState.OFF) 1f else 1f + (rms * 0.35f).coerceAtMost(0.38f)
    val animatedScale by animateFloatAsState(
        targetValue = targetScale,
        animationSpec = spring(stiffness = Spring.StiffnessMediumLow, dampingRatio = Spring.DampingRatioMediumBouncy),
        label = "orbScale"
    )

    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(118.dp)
                .clickable { onCycle() }
        ) {
            if (state != ListenerState.OFF) {
                Canvas(modifier = Modifier.size(116.dp).scale(animatedScale)) {
                    drawCircle(
                        brush = Brush.radialGradient(
                            colors = listOf(
                                palette.orbColors.first().copy(alpha = if (state == ListenerState.LIVE) 0.45f else 0.22f),
                                Color.Transparent
                            )
                        )
                    )
                }
            }

            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(76.dp)
                    .scale(animatedScale)
                    .clip(CircleShape)
                    .background(
                        if (state == ListenerState.OFF) {
                            Brush.linearGradient(listOf(Color(0xFF334155), Color(0xFF1E293B)))
                        } else {
                            Brush.linearGradient(palette.orbColors)
                        }
                    )
                    .border(1.dp, Color.White.copy(alpha = 0.25f), CircleShape)
            ) {
                val icon = when {
                    state == ListenerState.OFF -> Icons.Default.MicOff
                    isSpeaking -> Icons.Default.GraphicEq
                    else -> Icons.Default.Mic
                }
                Icon(
                    imageVector = icon,
                    contentDescription = "Listener Orb",
                    tint = Color.White,
                    modifier = Modifier.size(30.dp)
                )
            }
        }
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = when (state) {
                ListenerState.OFF -> "OFF (Tap to enable)"
                ListenerState.STANDBY -> "STANDBY • Wake-word"
                ListenerState.LIVE -> if (isSpeaking) "LIVE • Speaking" else "LIVE • Listening"
            },
            color = palette.textSecondary,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium
        )
    }
}
