package xyz.obsidion.nativeui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer

/**
 * Kotlin port of ios/Components/Effects/ShimmerEffect.swift.
 *
 * Sweeping-highlight shimmer applied via `Modifier.shimmering(active = …)`.
 * The underlying content keeps rendering at reduced opacity so a stale or
 * placeholder value (e.g. the home-screen "$0.00" before the first balance
 * fetch lands) stays readable while a brighter band scrolls across the glyphs
 * to telegraph "value is loading".
 *
 * Implementation note: iOS layers a full-opacity masked copy of the content
 * over a dimmed base. Compose renders the content once into an offscreen
 * layer and applies a DstIn alpha mask whose profile is `dimOpacity`
 * everywhere except the moving band, where it ramps to 1 — the same visual.
 */
fun Modifier.shimmering(
    active: Boolean,
    /** Seconds the highlight band takes to cross the content. */
    duration: Double = 1.4,
    /** Opacity of the base content while the shimmer runs. */
    dimOpacity: Float = 0.35f,
    /** Highlight band width as a fraction of the content's width. */
    bandWidthFraction: Float = 0.55f,
): Modifier = composed {
    if (!active) return@composed Modifier

    val transition = rememberInfiniteTransition(label = "shimmer")
    val phase by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = (duration * 1000).toInt(), easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "shimmerPhase",
    )

    Modifier
        .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
        .drawWithContent {
            drawContent()

            val bandW = maxOf(size.width * bandWidthFraction, 1f)
            // Band sweeps from fully off-screen left to fully off-screen right.
            val bandStart = phase * (size.width + bandW) - bandW
            val dim = Color.Black.copy(alpha = dimOpacity)
            val full = Color.Black
            drawRect(
                brush = Brush.horizontalGradient(
                    colorStops = arrayOf(
                        0f to dim,
                        0.5f to full,
                        1f to dim,
                    ),
                    startX = bandStart,
                    endX = bandStart + bandW,
                    tileMode = androidx.compose.ui.graphics.TileMode.Clamp,
                ),
                blendMode = BlendMode.DstIn,
            )
        }
}
