package xyz.obsidion.nativeui.components

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.graphics.graphicsLayer

/** Kotlin port of ios/Components/Numpad/NumpadTypes.swift. */
sealed class NumpadKey {
    data class Digit(val value: String) : NumpadKey()
    data object Decimal : NumpadKey()
    data object Backspace : NumpadKey()
}

/**
 * Press treatment mirroring `NumpadButtonStyle`: scale 0.92 + opacity 0.6
 * with a quick spring. Pair with a `clickable(indication = null)` sharing the
 * same [MutableInteractionSource].
 */
fun Modifier.numpadButtonStyle(interactionSource: MutableInteractionSource): Modifier = composed {
    val pressed by interactionSource.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) 0.92f else 1f,
        animationSpec = spring(dampingRatio = 0.7f, stiffness = Spring.StiffnessMedium),
        label = "numpadScale",
    )
    val alpha by animateFloatAsState(
        targetValue = if (pressed) 0.6f else 1f,
        animationSpec = spring(dampingRatio = 0.7f, stiffness = Spring.StiffnessMedium),
        label = "numpadAlpha",
    )
    graphicsLayer {
        scaleX = scale
        scaleY = scale
        this.alpha = alpha
    }
}
