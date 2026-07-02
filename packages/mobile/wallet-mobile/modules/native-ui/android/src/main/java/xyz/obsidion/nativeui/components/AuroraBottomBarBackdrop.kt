package xyz.obsidion.nativeui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of ios/Components/Backgrounds/AuroraBottomBarBackdrop.swift.
 *
 * Mirror of [AuroraTopBarBackdrop] for the bottom action bar. Re-paints the
 * AuroraBackground wash at the same *absolute* Y the screen-wide aurora
 * occupies, and applies a linear mask that fades from clear at the top (so
 * chat content scrolls *into* the bar) to opaque at the bottom.
 *
 * For a bottom-anchored bar, the bar's BOTTOM aligns with aurora unit y = 1;
 * a radial whose original center is at unit y = a_y lands at
 * `(a_y - 1) * scale + 1` in backdrop-local unit coords.
 *
 * @param maskFadeEnd location (0–1) where the top fade reaches full opacity.
 */
@Composable
fun AuroraBottomBarBackdrop(
    maskFadeEnd: Float = 0.3f,
    modifier: Modifier = Modifier,
) {
    val auroraReferenceHeight = 874f

    Box(
        modifier = modifier
            .fillMaxSize()
            .verticalAlphaMask(
                0f to 0f,
                maskFadeEnd to 1f,
                1f to 1f,
            )
            .drawBehind {
                val referencePx = auroraReferenceHeight * 1.dp.toPx()
                val scale = referencePx / maxOf(size.height, 1f)
                drawRect(AppTheme.surfaceDark)
                drawAuroraWashes(
                    violetCenter = Offset(0.55f * size.width, ((0.05f - 1f) * scale + 1f) * size.height),
                    indigoCenter = Offset(0.50f * size.width, ((0.30f - 1f) * scale + 1f) * size.height),
                    cyanCenter = Offset(0.45f * size.width, ((0.55f - 1f) * scale + 1f) * size.height),
                )
            },
    )
}
