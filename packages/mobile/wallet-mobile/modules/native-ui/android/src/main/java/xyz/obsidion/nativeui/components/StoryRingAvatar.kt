package xyz.obsidion.nativeui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of ios/Components/Shared/StoryRingAvatar.swift — gradient
 * initial avatar wrapped in a story ring, with an optional notification dot.
 */
@Composable
fun StoryRingAvatar(
    name: String,
    size: Dp = 48.dp,
    ringWidth: Dp = 2.dp,
    ringGap: Dp = 2.dp,
    hasUnviewedStory: Boolean = true,
    showNotificationDot: Boolean = false,
    notificationDotColor: Color = Color(0xFFF1F332),
    /**
     * Ring color shown while [hasUnviewedStory] is true. Defaults to the
     * gold "story" accent; the Home top bar overrides it with the brand
     * purple (#A000FF) to match the design.
     */
    unviewedRingColor: Color = AppTheme.accentGold,
    modifier: Modifier = Modifier,
) {
    val outerSize = size + (ringWidth + ringGap) * 2
    val ringColor by animateColorAsState(
        targetValue = if (hasUnviewedStory) unviewedRingColor else Color.White,
        animationSpec = tween(durationMillis = 250),
        label = "storyRingColor",
    )

    Box(modifier = modifier.size(outerSize)) {
        Box(
            modifier = Modifier
                .size(outerSize)
                .border(ringWidth, ringColor, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                modifier = Modifier
                    .size(size)
                    .clip(CircleShape)
                    .background(
                        Brush.linearGradient(
                            colors = listOf(Color(0xFF9907FF), Color(0xFF2E6DFE)),
                        ),
                    ),
                contentAlignment = Alignment.Center,
            ) {
                BasicText(
                    text = name.take(1).uppercase(),
                    style = TextStyle(
                        fontFamily = AppFonts.inter,
                        fontSize = (size * 0.42f).value.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Color.White,
                    ),
                )
            }
        }

        if (showNotificationDot) {
            val dotSize = maxOf(6.dp, size * 0.18f)
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .offset(x = 2.dp, y = (-2).dp)
                    .size(dotSize)
                    .clip(CircleShape)
                    .background(notificationDotColor)
                    .border(1.5.dp, AppTheme.surfaceDark, CircleShape),
            )
        }
    }
}
