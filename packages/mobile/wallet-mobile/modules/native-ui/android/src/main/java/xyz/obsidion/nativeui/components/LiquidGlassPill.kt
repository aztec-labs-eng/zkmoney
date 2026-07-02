package xyz.obsidion.nativeui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppFonts

/**
 * Kotlin port of ios/Components/Shared/LiquidGlassPill.swift.
 *
 * Small glass pill — `[icon] [label]` or `[label] [icon]`. The base primitive
 * used by `TransactionKindChip`, the contact chat bubbles, and the
 * send/request amount cards. Wraps [liquidGlassCapsule] so callers pick up
 * the shared glass treatment (translucent-fill fallback on Android).
 *
 * @param customIcon optional custom icon slot; when set, takes precedence
 *   over [icon]. Use it to host a Figma-traced [xyz.obsidion.nativeui.shapes.IconShape]
 *   instead of an SF-symbol placeholder.
 */
@Composable
fun LiquidGlassPill(
    label: String,
    icon: String,
    modifier: Modifier = Modifier,
    customIcon: (@Composable () -> Unit)? = null,
    iconLeading: Boolean = false,
    foreground: Color = Color.White,
    tint: Color? = null,
    tintOpacity: Float = 0f,
    fallbackFill: Color = Color.White.copy(alpha = 0.03f),
    labelFontSize: TextUnit = 10.sp,
    labelTracking: TextUnit = 0.sp,
    iconFontSize: TextUnit = 9.sp,
    horizontalPadding: Dp = 8.dp,
    verticalPadding: Dp = 2.dp,
    shadowColor: Color = Color.Black.copy(alpha = 0.1f),
    shadowRadius: Dp = 4.dp,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .liquidGlassCapsule(
                fallbackColor = fallbackFill,
                tintColor = tint,
                tintOpacity = tintOpacity,
                shadowColor = shadowColor,
                shadowRadius = shadowRadius,
            )
            .padding(horizontal = horizontalPadding, vertical = verticalPadding),
    ) {
        val labelView: @Composable () -> Unit = {
            BasicText(
                text = label,
                style = TextStyle(
                    fontFamily = AppFonts.inter,
                    fontSize = labelFontSize,
                    fontWeight = FontWeight.Medium,
                    letterSpacing = labelTracking,
                    color = foreground,
                ),
            )
        }
        val iconSlot: @Composable () -> Unit = {
            if (customIcon != null) {
                customIcon()
            } else {
                SFSymbol(name = icon, tint = foreground, fontSize = iconFontSize)
            }
        }

        if (iconLeading) {
            iconSlot()
            labelView()
        } else {
            labelView()
            iconSlot()
        }
    }
}
