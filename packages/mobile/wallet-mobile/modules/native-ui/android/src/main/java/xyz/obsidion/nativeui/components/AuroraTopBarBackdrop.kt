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
 * Kotlin port of ios/Components/Backgrounds/AuroraTopBarBackdrop.swift.
 *
 * Backdrop used behind sticky top bars (home, activity, notifications, …) so
 * scroll content slides under the bar and gradually disappears instead of
 * showing through a transparent surface.
 *
 * The backdrop re-paints the AuroraBackground wash at the same *absolute* Y
 * position the wash occupies on the full screen: each unit-Y gradient center
 * is scaled by `auroraReferenceHeight / backdropHeight` so the backdrop and
 * the screen blend seamlessly.
 *
 * @param maskFadeStart location (0–1) where the bottom fade begins. Use `0.7`
 *   for short bars, `0.85` for the taller pinned header on Activity. The mask
 *   is opaque from 0 to `maskFadeStart`, then linearly fades to clear at 1.
 */
@Composable
fun AuroraTopBarBackdrop(
    maskFadeStart: Float = 0.7f,
    modifier: Modifier = Modifier,
) {
    // AuroraBackground was tuned against an iPhone-sized canvas (~874pt tall).
    val auroraReferenceHeight = 874f

    Box(
        modifier = modifier
            .fillMaxSize()
            .verticalAlphaMask(
                0f to 1f,
                maskFadeStart to 1f,
                1f to 0f,
            )
            .drawBehind {
                val referencePx = auroraReferenceHeight * 1.dp.toPx()
                val scale = referencePx / maxOf(size.height, 1f)
                drawRect(AppTheme.surfaceDark)
                drawAuroraWashes(
                    violetCenter = Offset(0.55f * size.width, 0.05f * scale * size.height),
                    indigoCenter = Offset(0.50f * size.width, 0.30f * scale * size.height),
                    cyanCenter = Offset(0.45f * size.width, 0.55f * scale * size.height),
                )
            },
    )
}
