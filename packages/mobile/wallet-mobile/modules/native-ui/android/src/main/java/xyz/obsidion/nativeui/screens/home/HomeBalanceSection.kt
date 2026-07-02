package xyz.obsidion.nativeui.screens.home

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.components.shimmering
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Width-stable placeholder shown during the cold-start window. The exact
 * characters are unimportant — the blur renders them illegible — but a
 * digit-heavy mask gives the blur enough area to read as "a number is
 * loading here" rather than a flat smudge.
 */
private const val COLD_START_PLACEHOLDER = "$0,000.00"

/**
 * Kotlin port of ios/Screens/Home/HomeBalanceSection.swift.
 */
@Composable
fun HomeBalanceSection(
    label: String,
    amount: String,
    isHidden: Boolean = false,
    /**
     * While true, the amount text shimmers in place to indicate the
     * underlying balance is being fetched.
     */
    isLoading: Boolean = false,
    /**
     * True during the cold-start window — i.e. before the first balance
     * fetch has settled. Swaps the amount text for a blurred fixed-size
     * placeholder so the user doesn't see a misleading "$0.00".
     */
    isInitialLoad: Boolean = false,
    onToggleVisibility: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val interactionSource = remember { MutableInteractionSource() }

    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
            .fillMaxWidth()
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                onClick = { onToggleVisibility?.invoke() },
            ),
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BasicText(
                text = label,
                style = AppTypography.appCardTitleMedium.copy(color = AppTheme.secondaryText),
            )

            VisibilityIcon(isHidden = isHidden)
        }

        // Both texts are always laid out so the slot keeps the same size when
        // toggling hidden ↔ visible — only opacity changes.
        Box(contentAlignment = Alignment.CenterStart) {
            Box(
                modifier = Modifier
                    .alpha(if (isHidden) 0f else 1f)
                    .shimmering(active = !isHidden && isLoading),
            ) {
                if (isInitialLoad) {
                    // Blurred fixed-size placeholder — don't flash a misleading
                    // "$0.00" while the first balance fetch is still in flight.
                    // (Modifier.blur needs API 31+; on older devices the text
                    // renders un-blurred, which is an acceptable degradation.)
                    BasicText(
                        text = COLD_START_PLACEHOLDER,
                        style = AppTypography.appHero.copy(color = Color.White),
                        modifier = Modifier.blur(8.dp),
                    )
                } else {
                    BasicText(
                        text = amount,
                        style = AppTypography.appHero.copy(color = Color.White),
                    )
                }
            }
            BasicText(
                text = "****",
                style = AppTypography.appHero.copy(color = Color.White),
                modifier = Modifier.alpha(if (isHidden) 1f else 0f),
            )
        }
    }
}

/**
 * Balance visibility toggle glyph — the Remix `eye-fill` icon. When the
 * balance is hidden, a diagonal slash is cut through the eye (via a DstOut
 * gap so it reads cleanly over any background) and drawn on top, matching
 * Remix `eye-off`.
 */
@Composable
private fun VisibilityIcon(isHidden: Boolean) {
    Canvas(
        modifier = Modifier
            .size(18.dp)
            // Offscreen compositing so the DstOut slash punches through the
            // eye without erasing whatever is behind the icon.
            .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen),
    ) {
        drawPath(IconShapes.eyeFillIconShapePath(size), AppTheme.secondaryText)

        if (isHidden) {
            val slash = IconShapes.eyeSlashLineShapePath(size)
            drawPath(
                slash,
                Color.Black,
                style = Stroke(width = 3.6.dp.toPx(), cap = StrokeCap.Round),
                blendMode = BlendMode.DstOut,
            )
            drawPath(
                slash,
                AppTheme.secondaryText,
                style = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round),
            )
        }
    }
}
