package xyz.obsidion.nativeui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.background
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.IconCircle
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Components/Rows/SettingsRow.swift.
 *
 * The single row component used on Profile, Account & Privacy, and
 * Security & Privacy screens. Structure:
 *
 *   [IconCircle (optional)]  Label  <spacer>  [trailing slot]
 *
 * `icon = null` drops the leading icon circle entirely. [customIcon] takes
 * precedence over [icon] — use it for rows whose Figma icon doesn't have a
 * matching SF-symbol placeholder (wrap the shape in `IconCircleChrome { ... }`).
 */
@Composable
fun SettingsRow(
    label: String,
    icon: String? = null,
    customIcon: (@Composable () -> Unit)? = null,
    labelSize: Int = 16,
    disabled: Boolean = false,
    onTap: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    trailing: @Composable () -> Unit,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 44.dp)
            .scaleClickable(enabled = !disabled && onTap != null) { onTap?.invoke() },
    ) {
        if (customIcon != null) {
            customIcon()
        } else if (icon != null) {
            IconCircle(systemName = icon)
        }
        BasicText(
            text = label,
            style = TextStyle(
                fontFamily = AppFonts.inter,
                fontSize = labelSize.sp,
                fontWeight = FontWeight.Medium,
                color = if (disabled) Color.White.copy(alpha = 0.4f) else AppTheme.primaryText,
            ),
        )
        Spacer(modifier = Modifier.weight(1f))
        trailing()
    }
}

// MARK: - Reusable trailing glyphs / components

/** Editable pencil glyph — used on Account & Privacy rows like "zk.money tag". */
@Composable
fun PencilIcon(modifier: Modifier = Modifier) {
    SFSymbol(
        name = "pencil",
        tint = AppTheme.secondaryText,
        fontSize = 13.sp,
        fontWeight = FontWeight.SemiBold,
        modifier = modifier,
    )
}

/**
 * External-link glyph — used on "Follow us on X", "Rate us on App Store" rows.
 * Traced from Figma `Share-Box-Line Streamline Remix` (16x16 viewBox).
 */
@Composable
fun ExternalLinkIcon(modifier: Modifier = Modifier) {
    IconShape(
        path = IconShapes::shareBoxLineIconShapePath,
        tint = Color.White.copy(alpha = 0.7f),
        modifier = modifier.size(16.dp),
    )
}

/**
 * Streamline Remix `Spam-2-Fill` warning sign in `#E6657E` — used on Security
 * rows that need user attention (e.g. unclaimed secret key). Traced from Figma.
 */
@Composable
fun WarningDot(modifier: Modifier = Modifier) {
    IconShape(
        path = IconShapes::spam2FillIconShapePath,
        tint = Color(0xFFE6657E),
        modifier = modifier.size(24.dp),
    )
}

/**
 * Three small red capsules — used on the Profile tab "Security" row when
 * the account has outstanding security issues.
 */
@Composable
fun SeverityDots(modifier: Modifier = Modifier) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(3.dp),
        modifier = modifier.padding(end = 6.dp),
    ) {
        repeat(3) {
            androidx.compose.foundation.layout.Box(
                modifier = Modifier
                    .width(3.dp)
                    .height(12.dp)
                    .clip(CircleShape)
                    .background(Color(0xFFFF6B6B)),
            )
        }
    }
}
