package xyz.obsidion.nativeui.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/**
 * Kotlin port of ios/Components/Modal/ModalContainerView.swift.
 *
 * Full-screen modal chrome: a dark base + upper-left purple radial blob that
 * fade in, with the content sliding in from the right. The content lambda
 * receives `animateOut` so a screen can play the exit animation before the
 * host flips [isVisible] (mirroring the SwiftUI API).
 */
@Composable
fun ModalContainerView(
    isVisible: Boolean,
    modifier: Modifier = Modifier,
    content: @Composable (animateOut: () -> Unit) -> Unit,
) {
    val configuration = LocalConfiguration.current
    val density = LocalDensity.current
    val screenWidthPx = with(density) { configuration.screenWidthDp.dp.toPx() }

    val backgroundOpacity = remember { Animatable(0f) }
    val contentOffset = remember { Animatable(screenWidthPx) }
    val scope = rememberCoroutineScope()

    fun animateOut() {
        scope.launch {
            backgroundOpacity.animateTo(0f, tween(durationMillis = 200))
        }
        scope.launch {
            contentOffset.animateTo(
                screenWidthPx,
                spring(dampingRatio = 0.95f, stiffness = 380f),
            )
        }
    }

    // Drives both the tab-root case (mounted with isVisible already true —
    // SwiftUI's .onAppear branch) and later isVisible changes (.onChange).
    LaunchedEffect(isVisible) {
        if (isVisible) {
            launch { backgroundOpacity.animateTo(1f, tween(durationMillis = 250)) }
            launch {
                contentOffset.animateTo(0f, spring(dampingRatio = 0.92f, stiffness = 300f))
            }
        } else if (backgroundOpacity.value > 0f) {
            animateOut()
        }
    }

    val hitTestable = backgroundOpacity.value > 0f

    Box(
        modifier = modifier
            .fillMaxSize()
            .drawBehind {
                // Dark background + purple gradient blob, faded together.
                drawRect(Color(0xFF0B0B0B), alpha = backgroundOpacity.value)
                drawModalPurpleBlob(alpha = backgroundOpacity.value)
            },
    ) {
        if (hitTestable) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer { translationX = contentOffset.value },
            ) {
                content(::animateOut)
            }
        }
    }
}
