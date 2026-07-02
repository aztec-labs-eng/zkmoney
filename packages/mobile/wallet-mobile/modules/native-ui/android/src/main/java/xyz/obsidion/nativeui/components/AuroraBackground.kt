package xyz.obsidion.nativeui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of ios/Components/Backgrounds/AuroraBackground.swift — the dark
 * surface with three stacked radial washes (violet / indigo / cyan).
 */
@Composable
fun AuroraBackground(modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .fillMaxSize()
            .drawBehind {
                drawRect(AppTheme.surfaceDark)
                drawAuroraWashes(
                    violetCenter = Offset(0.55f * size.width, 0.05f * size.height),
                    indigoCenter = Offset(0.50f * size.width, 0.30f * size.height),
                    cyanCenter = Offset(0.45f * size.width, 0.55f * size.height),
                )
            },
    )
}

/** Aurora wash colors shared by the backdrops. */
internal val auroraViolet = Color(0xFF9907FF)
internal val auroraIndigo = Color(0xFF5349FF)
internal val auroraCyan = Color(0xFF0396FF)

/** Draws the three aurora radial washes (endRadius 480dp, matching iOS). */
internal fun DrawScope.drawAuroraWashes(
    violetCenter: Offset,
    indigoCenter: Offset,
    cyanCenter: Offset,
) {
    val radius = 480.dp.toPx()
    // Violet wash — brightest, top of the screen.
    drawRect(
        Brush.radialGradient(
            colors = listOf(auroraViolet.copy(alpha = 0.5f), Color.Transparent),
            center = violetCenter,
            radius = radius,
        ),
    )
    // Indigo wash — upper middle.
    drawRect(
        Brush.radialGradient(
            colors = listOf(auroraIndigo.copy(alpha = 0.4f), Color.Transparent),
            center = indigoCenter,
            radius = radius,
        ),
    )
    // Cyan wash — faint, fades the lower middle into the dark surface.
    drawRect(
        Brush.radialGradient(
            colors = listOf(auroraCyan.copy(alpha = 0.25f), Color.Transparent),
            center = cyanCenter,
            radius = radius,
        ),
    )
}

/**
 * Applies a vertical alpha mask — the Compose analogue of SwiftUI's
 * `.mask(LinearGradient(...))` used by the top/bottom bar backdrops.
 * [stops] map a vertical position (0–1) to an alpha value.
 */
internal fun Modifier.verticalAlphaMask(vararg stops: Pair<Float, Float>): Modifier =
    this
        .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
        .drawWithContent {
            drawContent()
            drawRect(
                brush = Brush.verticalGradient(
                    colorStops = stops
                        .map { (position, alpha) -> position to Color.Black.copy(alpha = alpha) }
                        .toTypedArray(),
                ),
                blendMode = BlendMode.DstIn,
            )
        }
