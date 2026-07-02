package xyz.obsidion.nativeui.screens.activity.transactiondetail

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.StatusPill
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Screens/Activity/TransactionDetail/ActivityTxProgressIndicator.swift —
 * the rotating progress ring, the determinate loading bar, and the high-level
 * status pills (Pending / Successful / Failed / Cancelled / Replaced).
 */
@Composable
fun ActivityTxProgressRing(
    progress: Double,
    icon: String,
    modifier: Modifier = Modifier,
) {
    val transition = rememberInfiniteTransition(label = "txProgressRing")
    val rotation by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 2400, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "txProgressRingAngle",
    )

    Box(modifier = modifier, contentAlignment = Alignment.Center) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val strokeWidth = 3.dp.toPx()
            val arcSize = Size(size.width - strokeWidth, size.height - strokeWidth)
            val topLeft = Offset(strokeWidth / 2f, strokeWidth / 2f)

            // Track ring.
            drawArc(
                color = AppTheme.divider,
                startAngle = 0f,
                sweepAngle = 360f,
                useCenter = false,
                topLeft = topLeft,
                size = arcSize,
                style = Stroke(width = strokeWidth),
            )

            // Rotating gradient-trimmed progress arc.
            val sweep = 360f * maxOf(0.05f, progress.coerceIn(0.0, 1.0).toFloat())
            rotate(rotation - 90f) {
                drawArc(
                    brush = Brush.linearGradient(
                        colors = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
                    ),
                    startAngle = 0f,
                    sweepAngle = sweep,
                    useCenter = false,
                    topLeft = topLeft,
                    size = arcSize,
                    style = Stroke(width = strokeWidth, cap = StrokeCap.Round),
                )
            }

            // Inner translucent disk.
            val inset = 8.dp.toPx()
            drawCircle(
                color = Color.White.copy(alpha = 0.03f),
                radius = (size.minDimension - inset * 2f) / 2f,
            )
        }

        SFSymbol(name = icon, tint = Color.White, fontSize = 32.sp)
    }
}

@Composable
fun ActivityTxLoadingBar(
    progress: Double,
    timeRemaining: String,
    modifier: Modifier = Modifier,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier,
    ) {
        BasicText(
            text = timeRemaining,
            style = AppTypography.appCardTitleMedium.copy(color = AppTheme.primaryText),
        )

        Box(contentAlignment = Alignment.CenterStart) {
            Box(
                modifier = Modifier
                    .width(220.dp)
                    .height(6.dp)
                    .clip(CircleShape)
                    .background(Color.White.copy(alpha = 0.1f)),
            )
            Box(
                modifier = Modifier
                    .padding(horizontal = 1.dp)
                    .width(maxOf(12.dp, 220.dp * progress.coerceIn(0.0, 1.0).toFloat()))
                    .height(4.dp)
                    .clip(CircleShape)
                    .background(AppTheme.purpleCyanGradient),
            )
        }
    }
}

// MARK: - status pills (Cancelled / Replaced / Pending / Successful / Failed)
//
// Mirrors the existing `StatusPill` look used for Successful / Awaiting claim.

@Composable
fun ActivityCancelledStatusPill(modifier: Modifier = Modifier) {
    StatusPill(
        label = "Cancelled",
        icon = "xmark.octagon.fill",
        labelColor = AppTheme.accentPink,
        iconColor = AppTheme.accentPink,
        modifier = modifier,
    )
}

@Composable
fun ActivityReplacedStatusPill(modifier: Modifier = Modifier) {
    StatusPill(
        label = "Replaced",
        icon = "arrow.triangle.2.circlepath",
        labelColor = AppTheme.accentGreen,
        iconColor = AppTheme.accentGreen,
        modifier = modifier,
    )
}

@Composable
fun ActivityPendingStatusPill(modifier: Modifier = Modifier) {
    StatusPill(
        label = "Pending",
        icon = "clock.fill",
        labelColor = AppTheme.accentGold,
        iconColor = AppTheme.accentGold,
        modifier = modifier,
    )
}

@Composable
fun ActivitySuccessfulStatusPill(modifier: Modifier = Modifier) {
    StatusPill(
        label = "Successful",
        icon = "checkmark.seal.fill",
        labelColor = AppTheme.accentGreen,
        iconColor = AppTheme.accentGreen,
        modifier = modifier,
    )
}

@Composable
fun ActivityFailedStatusPill(modifier: Modifier = Modifier) {
    StatusPill(
        label = "Failed",
        icon = "exclamationmark.triangle.fill",
        labelColor = AppTheme.accentPink,
        iconColor = AppTheme.accentPink,
        modifier = modifier,
    )
}
