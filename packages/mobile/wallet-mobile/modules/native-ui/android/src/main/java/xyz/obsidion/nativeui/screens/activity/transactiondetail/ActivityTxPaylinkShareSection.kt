package xyz.obsidion.nativeui.screens.activity.transactiondetail

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.CopyFeedbackButton
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Activity/TransactionDetail/ActivityTxPaylinkShareSection.swift —
 * underlined claim link + Copy/Share buttons rendered in the paylink detail
 * sheet (Figma 8233-7531). Tapping the link copies it; the dedicated Copy and
 * Share buttons fire their callbacks.
 *
 * Asset notes: the Figma glyphs `icon-file-copy-line` /
 * `icon-share-forward-2-line` are SVG-only imagesets on iOS, so no PNG could
 * be copied — the copy glyph falls back to a "⧉" text placeholder and the
 * share glyph to the traced share-forward fill shape.
 * TODO(asset: icon-file-copy-line) TODO(asset: icon-share-forward-2-line)
 */
@Composable
fun ActivityTxPaylinkShareSection(
    claimURL: String,
    claimURLSuffix: String,
    onCopy: () -> Unit = {},
    onShare: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier.fillMaxWidth(),
    ) {
        // Underlined link — tapping copies.
        Row(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .scaleClickable(onClick = onCopy)
                .testTag("paylink-link"),
        ) {
            BasicText(
                text = claimURL + claimURLSuffix,
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Medium,
                    letterSpacing = (-0.176).sp,
                    color = Color.White,
                    textDecoration = TextDecoration.Underline,
                ),
                maxLines = 1,
                // SwiftUI truncates in the middle; Compose only supports tail ellipsis.
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            CopyGlyph(size = 16.dp)
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            CopyFeedbackButton(
                action = onCopy,
                modifier = Modifier
                    .weight(1f)
                    .testTag("paylink-copy-button"),
            ) { copied ->
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(38.dp)
                        .clip(CircleShape)
                        .background(Color.White.copy(alpha = 0.1f))
                        .border(1.dp, Color.White.copy(alpha = 0.1f), CircleShape),
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (copied) {
                            BasicText(
                                text = "✓",
                                style = TextStyle(
                                    fontSize = 16.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = Color.White,
                                ),
                            )
                        } else {
                            CopyGlyph(size = 18.dp)
                        }
                        BasicText(
                            text = if (copied) "Copied!" else "Copy link",
                            style = TextStyle(
                                fontFamily = AppFonts.sen,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = Color.White,
                            ),
                        )
                    }
                }
            }

            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .weight(1f)
                    .height(38.dp)
                    .clip(CircleShape)
                    .background(AppTheme.purpleCyanGradient)
                    .scaleClickable(onClick = onShare)
                    .testTag("paylink-share-button"),
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconShape(
                        path = IconShapes::shareForwardFillIconShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(18.dp),
                    )
                    BasicText(
                        text = "Share",
                        style = TextStyle(
                            fontFamily = AppFonts.sen,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = Color.White,
                        ),
                    )
                }
            }
        }
    }
}

/** Text placeholder for the SVG-only `icon-file-copy-line` Figma glyph. */
@Composable
private fun CopyGlyph(size: androidx.compose.ui.unit.Dp) {
    BasicText(
        text = "⧉", // TODO(asset: icon-file-copy-line)
        style = TextStyle(
            fontSize = (size.value - 2f).sp,
            fontWeight = FontWeight.Medium,
            color = Color.White,
        ),
    )
}
