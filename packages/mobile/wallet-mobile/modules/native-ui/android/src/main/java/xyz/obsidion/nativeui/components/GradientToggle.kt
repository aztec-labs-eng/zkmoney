package xyz.obsidion.nativeui.components

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of ios/Components/Buttons/GradientToggle.swift.
 *
 * Pill-shaped toggle. ON: purple→cyan gradient track + white knob. OFF:
 * translucent white track + dim knob.
 */
@Composable
fun GradientToggle(
    isOn: Boolean,
    onToggle: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val interactionSource = remember { MutableInteractionSource() }
    // Knob travel: 64 - 24 - 2*2 = 36dp between leading and trailing rest points.
    val knobOffset by animateDpAsState(
        targetValue = if (isOn) 36.dp else 0.dp,
        animationSpec = tween(durationMillis = 180),
        label = "gradientToggleKnob",
    )

    Box(
        modifier = modifier
            .size(width = 64.dp, height = 28.dp)
            .clip(CircleShape)
            .then(
                if (isOn) Modifier.background(AppTheme.purpleCyanGradient)
                else Modifier.background(Color.White.copy(alpha = 0.1f)),
            )
            .clickable(
                interactionSource = interactionSource,
                indication = null,
            ) { onToggle(!isOn) },
        contentAlignment = Alignment.CenterStart,
    ) {
        Box(
            modifier = Modifier
                .padding(horizontal = 2.dp)
                .offset(x = knobOffset)
                .size(24.dp)
                .clip(CircleShape)
                .background(if (isOn) Color.White else AppTheme.secondaryText),
        )
    }
}
