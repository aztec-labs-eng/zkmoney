package xyz.obsidion.nativeui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp

/**
 * Kotlin port of ios/Components/NavBars/TabBar/TabBarShell.swift.
 *
 * Full-bleed positioning + visibility wrapper for [TabBarContentView]. The
 * shell fills whatever frame the React host gives it (typically the bottom
 * ~100dp slot of the screen) and positions the pill bar at the bottom-center
 * with a 12dp side margin and 24dp bottom margin. Empty area inside the
 * shell must be non-interactive so taps fall through to the screen below —
 * the hidden bar is fully removed from hit-testing (mirroring the iOS
 * `allowsHitTesting(!isHidden)` gate).
 */
@Composable
fun TabBarShell(
    viewModel: TabBarViewModel,
    onTabPress: ((String) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    // Horizontal inset from the screen edges to the pill (Figma: 378pt pill
    // on a 402pt frame → 12 each side).
    val sidePadding = 12.dp
    // Gap between the pill and the bottom of its slot (Figma: 24).
    val bottomPadding = 24.dp
    // Slide distance for the hide transition.
    val hideTranslation = 120.dp
    // Pill bar is a capsule; 63dp tall → 31.5dp radius, reused on the halo clip.
    val pillCornerRadius = 31.5.dp

    val density = LocalDensity.current
    val hidden = viewModel.isHidden
    val alpha by animateFloatAsState(
        targetValue = if (hidden) 0f else 1f,
        animationSpec = spring(dampingRatio = 0.85f, stiffness = 380f),
        label = "tabBarAlpha",
    )
    val translation by animateFloatAsState(
        targetValue = if (hidden) with(density) { hideTranslation.toPx() } else 0f,
        animationSpec = spring(dampingRatio = 0.85f, stiffness = 380f),
        label = "tabBarTranslation",
    )

    Box(modifier = modifier.fillMaxSize()) {
        // Dark gradient fade above the pill — matches Figma's
        // `bg-gradient-to-b from-transparent to-[84.135%] to-black/0.9` so the
        // tab bar visually separates from scrolling content behind it.
        // Constrained to the pill width so it reads as a localized halo.
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .padding(horizontal = sidePadding)
                .padding(bottom = bottomPadding)
                .height(63.dp)
                .graphicsLayer { this.alpha = alpha }
                // Soft blur so the clip edge reads as a glow instead of a
                // hard-edged dark band above the pill.
                .blur(12.dp)
                .clip(RoundedCornerShape(pillCornerRadius))
                .background(
                    Brush.verticalGradient(
                        colorStops = arrayOf(
                            0f to Color.Transparent,
                            0.84135f to Color.Black.copy(alpha = 0.45f),
                            1f to Color.Black.copy(alpha = 0.45f),
                        ),
                    ),
                ),
        )

        // The hidden bar must not steal touches from screens that overlay it
        // (e.g. an action bar) — remove it entirely once hidden.
        if (!hidden || alpha > 0.01f) {
            TabBarContentView(
                viewModel = viewModel,
                onTabPress = if (hidden) null else onTabPress,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(horizontal = sidePadding)
                    .padding(bottom = bottomPadding)
                    .graphicsLayer {
                        this.alpha = alpha
                        translationY = translation
                    },
            )
        }
    }
}
