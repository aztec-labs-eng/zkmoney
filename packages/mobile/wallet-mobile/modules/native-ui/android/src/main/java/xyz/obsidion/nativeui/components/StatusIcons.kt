package xyz.obsidion.nativeui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme

/** Kotlin port of ios/Components/Effects/StatusIcons.swift. */

/**
 * "✓✓" delivery indicator. Streamline Remix `micro/check` traced from Figma —
 * two overlapping cursive checkmarks in the Figma green `#56E79D` by default.
 * Used as the confirmation marker on confirmed chat bubbles and similar
 * transaction statuses. [size] sets the frame side (the Figma asset is 14×14).
 */
@Composable
fun DoubleCheckIcon(
    color: Color = Color(0xFF56E79D),
    size: Dp = 14.dp,
    modifier: Modifier = Modifier,
) {
    IconShape(
        path = IconShapes::microDoubleCheckIconShapePath,
        tint = color,
        modifier = modifier.size(size),
    )
}

/**
 * Continuously-rotating spinner. Used for pending states in chat bubbles and
 * anywhere "in flight" needs to be telegraphed. An open-arc loading ring
 * (Figma): a circle with ~20% trimmed away so the gap reads as "spinning".
 */
@Composable
fun RotatingSpinnerIcon(
    size: Dp = 10.dp,
    color: Color = AppTheme.secondaryText,
    period: Double = 1.4,
    modifier: Modifier = Modifier,
) {
    val transition = rememberInfiniteTransition(label = "rotatingSpinner")
    val rotation by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = (period * 1000).toInt(), easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "rotatingSpinnerAngle",
    )

    Canvas(modifier = modifier.size(size)) {
        val strokeWidth = maxOf(1.5.dp.toPx(), this.size.minDimension * 0.12f)
        rotate(rotation) {
            drawArc(
                color = color,
                startAngle = 0f,
                sweepAngle = 0.8f * 360f,
                useCenter = false,
                topLeft = androidx.compose.ui.geometry.Offset(strokeWidth / 2f, strokeWidth / 2f),
                size = androidx.compose.ui.geometry.Size(
                    this.size.width - strokeWidth,
                    this.size.height - strokeWidth,
                ),
                style = Stroke(width = strokeWidth, cap = StrokeCap.Round),
            )
        }
    }
}
