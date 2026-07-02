package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.text.BasicText
import androidx.compose.ui.text.TextStyle
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

enum class PrimaryButtonStyle { Gradient, Dark }

/**
 * Full-width capsule primary CTA mirroring ios/Components/Buttons/PrimaryGradientButton.swift.
 * 56dp height, 18sp Sen semibold white label; gradient (purple→cyan) or dark style;
 * opaque faint rendering when disabled.
 */
@Composable
fun PrimaryGradientButton(
    title: String,
    modifier: Modifier = Modifier,
    style: PrimaryButtonStyle = PrimaryButtonStyle.Gradient,
    isDisabled: Boolean = false,
    onClick: () -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    val shape = CircleShape

    var base = modifier
        .fillMaxWidth()
        .height(56.dp)
        .clip(shape)

    base = when (style) {
        PrimaryButtonStyle.Gradient -> {
            // Disabled: composite the gradient over a solid dark fill so the
            // capsule stays fully opaque (see iOS comment about bottom bars).
            if (isDisabled) {
                base
                    .background(Color(0xFF1A1A1A))
                    .background(AppTheme.purpleCyanGradient, alpha = 0.35f)
            } else {
                base.background(AppTheme.purpleCyanGradient)
            }
        }
        PrimaryButtonStyle.Dark ->
            base
                .background(Color(0xFF1A1A1A))
                .border(1.dp, Color(0xFF2A2A2A), shape)
    }

    Box(
        modifier = base.clickable(
            interactionSource = interactionSource,
            indication = null,
            enabled = !isDisabled,
            onClick = onClick,
        ),
        contentAlignment = Alignment.Center,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            BasicText(
                text = title,
                style = AppTypography.appSectionHead.copy(
                    color = if (isDisabled) Color.White.copy(alpha = 0.5f) else Color.White,
                    textAlign = TextAlign.Center,
                ),
            )
        }
    }
}

/**
 * Translucent circular icon button mirroring GlassCircleButton (glass effect
 * approximated with a white-alpha fill on Android).
 */
@Composable
fun GlassCircleButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    Box(
        modifier = modifier
            .size(40.dp)
            .clip(CircleShape)
            .background(Color.White.copy(alpha = 0.12f))
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                onClick = onClick,
            ),
        contentAlignment = Alignment.Center,
    ) {
        content()
    }
}
