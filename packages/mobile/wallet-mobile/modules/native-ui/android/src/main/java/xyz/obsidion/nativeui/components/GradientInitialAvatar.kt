package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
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

/**
 * Kotlin port of ios/Components/Avatars/GradientInitialAvatar.swift.
 *
 * Reusable gradient avatar — a circle filled with a top-leading→bottom-trailing
 * gradient from [colors], with the first letter of [name] centered. Pass
 * `ringed = true` for the white "story" ring used on the current user across
 * the chat bubbles, amount cards, and detail headers.
 */
@Composable
fun GradientInitialAvatar(
    name: String,
    colors: List<Color>,
    size: Dp,
    ringed: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val ringWidth = size * 0.039f
    val ringInset = if (ringed) maxOf(2.dp, size * 0.05f) else 0.dp
    val fontSize = (size - ringInset * 2) * 0.42f

    val initial = (name.firstOrNull()?.toString() ?: "?").uppercase()

    Box(modifier = modifier.size(size), contentAlignment = Alignment.Center) {
        if (ringed) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .border(ringWidth, Color.White, CircleShape),
            )
        }
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(ringInset)
                .clip(CircleShape)
                .background(Brush.linearGradient(colors = colors.forGradient())),
            contentAlignment = Alignment.Center,
        ) {
            BasicText(
                text = initial,
                style = TextStyle(
                    fontFamily = AppFonts.inter,
                    fontSize = fontSize.value.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White,
                ),
            )
        }
    }
}

/** Brush.linearGradient needs at least two colors; degrade gracefully. */
internal fun List<Color>.forGradient(): List<Color> = when {
    size >= 2 -> this
    size == 1 -> listOf(this[0], this[0])
    else -> listOf(Color.White, Color.White)
}
