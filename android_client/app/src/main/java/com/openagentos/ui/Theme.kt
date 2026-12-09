package com.openagentos.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import com.openagentos.core.AndroidThemeId

data class OpenAgentColors(
    val bgRoot: Color,
    val bgCard: Color,
    val bgElevated: Color,
    val borderHairline: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val accent: Color,
    val orbColors: List<Color>
)

private val AuroraPalette = OpenAgentColors(
    bgRoot = Color(0xFF090B12),
    bgCard = Color(0xB80F121C),
    bgElevated = Color(0xC7242A40),
    borderHairline = Color(0x1FFFFFFF),
    textPrimary = Color(0xFFF8FAFC),
    textSecondary = Color(0xFF94A3B8),
    accent = Color(0xFF6366F1),
    orbColors = listOf(Color(0xFF6366F1), Color(0xFF38BDF8), Color(0xFFA855F7))
)

private val NeonPalette = OpenAgentColors(
    bgRoot = Color(0xFF05060B),
    bgCard = Color(0xD6080A12),
    bgElevated = Color(0xE016182C),
    borderHairline = Color(0x5922D3EE),
    textPrimary = Color(0xFFF0FDFA),
    textSecondary = Color(0xFF67E8F9),
    accent = Color(0xFF22D3EE),
    orbColors = listOf(Color(0xFF22D3EE), Color(0xFFD946EF), Color(0xFF8B5CF6))
)

private val MinimalPalette = OpenAgentColors(
    bgRoot = Color(0xFF121214),
    bgCard = Color(0xF5161618),
    bgElevated = Color(0xFA2A2A2E),
    borderHairline = Color(0x14FFFFFF),
    textPrimary = Color(0xFFFAFAFA),
    textSecondary = Color(0xFFA1A1AA),
    accent = Color(0xFFE4E4E7),
    orbColors = listOf(Color(0xFFE4E4E7), Color(0xFFA1A1AA), Color(0xFF71717A))
)

val LocalOpenAgentColors = staticCompositionLocalOf { AuroraPalette }

@Composable
fun OpenAgentTheme(themeId: AndroidThemeId, content: @Composable () -> Unit) {
    val palette = when (themeId) {
        AndroidThemeId.AURORA_GLASS -> AuroraPalette
        AndroidThemeId.NEON_PULSE -> NeonPalette
        AndroidThemeId.PURE_MINIMAL -> MinimalPalette
    }
    val scheme = darkColorScheme(
        primary = palette.accent,
        background = palette.bgRoot,
        surface = palette.bgCard,
        onBackground = palette.textPrimary,
        onSurface = palette.textPrimary
    )
    CompositionLocalProvider(LocalOpenAgentColors provides palette) {
        MaterialTheme(colorScheme = scheme, content = content)
    }
}
