package xyz.obsidion.nativeui.screens.settings.securityprivacy

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.scaleClickable
import kotlin.math.cos
import kotlin.math.sin

/**
 * Kotlin port of ios/Screens/Settings/SecurityPrivacy/SecurityMeterView.swift —
 * the "Security level: Low/Medium/High" gradient card with the 3-bar meter.
 */
@Composable
fun SecurityMeterView(
    level: SecurityLevelValue,
    onTap: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .scaleClickable { onTap?.invoke() },
    ) {
        MeterBackground()

        Row(
            horizontalArrangement = Arrangement.spacedBy(24.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 18.dp, vertical = 26.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    BasicText(
                        text = "Security level:",
                        style = sen20Medium.copy(color = Color.White),
                    )
                    BasicText(
                        text = level.displayLabel,
                        style = sen20Medium.copy(color = level.displayColor),
                    )
                }
                BasicText(
                    text = "Backup your account",
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Normal,
                        color = Color.White,
                    ),
                )
            }
            Spacer(modifier = Modifier.weight(1f))
            MeterBars(level)
        }
    }
}

private val sen20Medium = TextStyle(
    fontFamily = AppFonts.sen,
    fontSize = 20.sp,
    fontWeight = FontWeight.Medium,
)

/**
 * 3 capsule bars at ascending heights (12 / 20 / 28). Filled bars are in the
 * level's accent color; unfilled bars are a dim variant so the meter still
 * reads as "Low/Med/High" rather than gray.
 */
@Composable
private fun MeterBars(level: SecurityLevelValue) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.Bottom,
        modifier = Modifier.height(28.dp),
    ) {
        MeterBar(height = 12.dp, filled = level.filledBars >= 1, color = level.displayColor)
        MeterBar(height = 20.dp, filled = level.filledBars >= 2, color = level.displayColor)
        MeterBar(height = 28.dp, filled = level.filledBars >= 3, color = level.displayColor)
    }
}

@Composable
private fun MeterBar(height: Dp, filled: Boolean, color: Color) {
    Box(
        modifier = Modifier
            .size(width = 5.dp, height = height)
            .clip(CircleShape)
            .background(if (filled) color else Color.White.copy(alpha = 0.30f)),
    )
}

/**
 * Three-layer background mirroring the Figma meter card. The Figma's accent
 * is a soft glow concentrated in the TOP-RIGHT corner — not a sweeping
 * diagonal band. A radial gradient anchored at the top-right for the
 * highlight, over a diagonal dark fade that deepens toward the bottom-left.
 *
 *   1. Solid deep indigo base.
 *   2. Diagonal dark fade — deepens the lower-left.
 *   3. Radial accent at the top-right corner — soft, contained.
 */
@Composable
private fun androidx.compose.foundation.layout.BoxScope.MeterBackground() {
    // matchParentSize is a BoxScope member (resolved via the receiver — the
    // top-level import is intentionally avoided).
    Canvas(modifier = Modifier.matchParentSize()) {
        // 1. Solid deep indigo base.
        drawRect(Color(0xFF180074))

        // 2. Diagonal dark fade, CSS angle 225° (flow toward bottom-left →
        //    dark corner there). Computed like the iOS AngledLinearGradient.
        val radians = ((225.0 - 90.0) * Math.PI / 180.0)
        val dx = (cos(radians) / 2).toFloat()
        val dy = (sin(radians) / 2).toFloat()
        val start = Offset((0.5f - dx) * size.width, (0.5f - dy) * size.height)
        val end = Offset((0.5f + dx) * size.width, (0.5f + dy) * size.height)
        drawRect(
            Brush.linearGradient(
                colorStops = arrayOf(
                    0.30f to Color.Black.copy(alpha = 0f),
                    1.0f to Color.Black.copy(alpha = 0.55f),
                ),
                start = start,
                end = end,
            ),
        )

        // 3. Radial accent at the top-right corner — soft, contained.
        drawRect(
            Brush.radialGradient(
                colorStops = arrayOf(
                    0f to Color.White.copy(alpha = 0.35f),
                    0.30f to Color.White.copy(alpha = 0.10f),
                    0.75f to Color.Transparent,
                ),
                center = Offset(size.width * 0.95f, 0f),
                radius = 180.dp.toPx(),
            ),
        )
    }
}
