package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.theme.AppTheme

enum class RadialAnchor { Top, Bottom }

/**
 * Shared full-screen background mirroring ios/Components/RadialPurpleBackground.swift:
 * dark #070707 base with a purple→cyan radial glow centered just past one edge.
 */
@Composable
fun RadialPurpleBackground(anchor: RadialAnchor = RadialAnchor.Top, modifier: Modifier = Modifier) {
    val configuration = LocalConfiguration.current
    val density = LocalDensity.current
    val heightPx = with(density) { configuration.screenHeightDp.dp.toPx() }
    val widthPx = with(density) { configuration.screenWidthDp.dp.toPx() }

    val centerY = if (anchor == RadialAnchor.Top) -0.2f * heightPx else 1.2f * heightPx

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(AppTheme.surfaceDark)
            .background(
                Brush.radialGradient(
                    colorStops = arrayOf(
                        0.0f to AppTheme.cardGradientStart,
                        0.4f to AppTheme.cardGradientStart,
                        0.65f to AppTheme.cardGradientEnd,
                        0.85f to AppTheme.surfaceDark.copy(alpha = 0.5f),
                        1.0f to AppTheme.surfaceDark,
                    ),
                    center = Offset(widthPx / 2f, centerY),
                    radius = heightPx * 0.8f,
                ),
            ),
    )
}
