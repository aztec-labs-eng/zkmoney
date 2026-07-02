package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.theme.AppTheme
import kotlin.math.roundToInt

/**
 * Kotlin port of `PurpleBlueGradientBackground` from
 * ios/Components/RadialPurpleBackground.swift (the `RadialPurpleBackground`
 * view itself is already ported in Backgrounds.kt).
 *
 * Violet→blue→dark background, a 1:1 reproduction of Figma node 5781-976: a
 * large elliptical-gradient blob (715×858), blurred and rotated −75°, anchored
 * so its center sits at ~30% across and near the top edge of the screen, so
 * the colour fills the upper third and fades into the `#070707` base below.
 */
@Composable
fun PurpleBlueGradientBackground(modifier: Modifier = Modifier) {
    Box(modifier = modifier.fillMaxSize().background(AppTheme.surfaceDark)) {
        Box(
            modifier = Modifier
                // SwiftUI `.position(x: 0.3w, y: 0.2w)` centers the blob there.
                .layout { measurable, constraints ->
                    val placeable = measurable.measure(Constraints())
                    layout(constraints.maxWidth, constraints.maxHeight) {
                        val cx = (constraints.maxWidth * 0.3f).roundToInt()
                        val cy = (constraints.maxWidth * 0.2f).roundToInt()
                        placeable.place(
                            IntOffset(cx - placeable.width / 2, cy - placeable.height / 2),
                        )
                    }
                }
                .size(width = 715.3.dp, height = 857.59.dp)
                .rotate(-75f)
                .blur(65.dp)
                .clip(RoundedCornerShape(807.59.dp))
                .background(
                    // SwiftUI EllipticalGradient approximated with a radial
                    // gradient over the blob's own (already elongated) frame.
                    Brush.radialGradient(
                        colorStops = arrayOf(
                            0.27f to Color(red = 0.6f, green = 0.03f, blue = 1f),
                            0.40f to Color(red = 0.53f, green = 0.09f, blue = 1f),
                            0.53f to Color(red = 0.46f, green = 0.16f, blue = 1f),
                            0.78f to Color(red = 0.18f, green = 0.43f, blue = 1f),
                            1.00f to Color(red = 0.09f, green = 0.09f, blue = 0.09f),
                        ),
                    ),
                ),
        )
    }
}
