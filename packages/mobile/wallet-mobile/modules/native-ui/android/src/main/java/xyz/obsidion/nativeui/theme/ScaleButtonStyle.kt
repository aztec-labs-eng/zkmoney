package xyz.obsidion.nativeui.theme

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.graphics.graphicsLayer
import kotlinx.coroutines.delay

/**
 * Kotlin port of ios/Theme/ScaleButtonStyle.swift.
 *
 * SwiftUI's `ScaleButtonStyle` (scale 0.9 + opacity 0.7 with spring on press)
 * becomes a modifier chain: apply [scaleButtonStyle] to the clickable content.
 * It draws no indication of its own — pair with `indication = null` in the
 * `clickable` that shares the same [MutableInteractionSource].
 */
fun Modifier.scaleButtonStyle(
    interactionSource: MutableInteractionSource,
    pressedScale: Float = 0.9f,
    pressedAlpha: Float = 0.7f,
): Modifier = composed {
    val pressed by interactionSource.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) pressedScale else 1f,
        animationSpec = spring(dampingRatio = 0.6f, stiffness = Spring.StiffnessMediumLow),
        label = "scaleButtonScale",
    )
    val alpha by animateFloatAsState(
        targetValue = if (pressed) pressedAlpha else 1f,
        animationSpec = spring(dampingRatio = 0.6f, stiffness = Spring.StiffnessMediumLow),
        label = "scaleButtonAlpha",
    )
    graphicsLayer {
        scaleX = scale
        scaleY = scale
        this.alpha = alpha
    }
}

/**
 * Convenience: clickable with the ScaleButtonStyle press treatment and no
 * ripple — the Compose analogue of `Button { ... }.buttonStyle(ScaleButtonStyle())`.
 */
fun Modifier.scaleClickable(enabled: Boolean = true, onClick: () -> Unit): Modifier = composed {
    val interactionSource = remember { MutableInteractionSource() }
    this
        .scaleButtonStyle(interactionSource)
        .clickable(
            interactionSource = interactionSource,
            indication = null,
            enabled = enabled,
            onClick = onClick,
        )
}

/**
 * Shared "Copied!" feedback for every copy button in the app — the Compose
 * mirror of `CopyFeedbackButton`. A tap runs [action], flips the label into
 * its "copied" state for [resetAfter] seconds, then reverts. Re-taps restart
 * the timer instead of flickering.
 */
@Composable
fun CopyFeedbackButton(
    action: () -> Unit,
    resetAfter: Double = 2.0,
    modifier: Modifier = Modifier,
    label: @Composable (copied: Boolean) -> Unit,
) {
    var copied by remember { mutableStateOf(false) }
    var generation by remember { mutableStateOf(0) }

    androidx.compose.runtime.LaunchedEffect(generation) {
        if (generation > 0) {
            copied = true
            delay((resetAfter * 1000).toLong())
            copied = false
        }
    }

    androidx.compose.foundation.layout.Box(
        modifier = modifier.scaleClickable {
            action()
            generation += 1
        },
    ) {
        label(copied)
    }
}
