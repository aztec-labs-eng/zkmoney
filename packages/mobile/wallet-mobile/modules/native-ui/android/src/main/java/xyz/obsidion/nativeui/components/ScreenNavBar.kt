package xyz.obsidion.nativeui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Components/NavBars/ScreenNavBar.swift.
 *
 * Standard nav bar used by full-screen and modal screens, plus tab roots.
 * Layout: optional leading glass-circle button (back arrow or close icon) +
 * title (with optional subtitle) + optional trailing slot.
 *
 * [titleAlignment] controls whether the title sits truly centered against the
 * frame (default — overlaid so leading/trailing widths don't push it
 * off-center), or aligned next to the leading button.
 *
 * Pass `onLeading = null` for tab roots that don't need a back/close button.
 */
enum class ScreenNavBarLeadingIcon { Back, Close }

enum class ScreenNavBarTitleAlignment { Center, Leading }

@Composable
fun ScreenNavBar(
    title: String,
    subtitle: String? = null,
    leadingIcon: ScreenNavBarLeadingIcon = ScreenNavBarLeadingIcon.Back,
    titleAlignment: ScreenNavBarTitleAlignment = ScreenNavBarTitleAlignment.Center,
    onLeading: (() -> Unit)?,
    modifier: Modifier = Modifier,
    trailing: @Composable () -> Unit = {},
) {
    val barModifier = modifier
        .fillMaxWidth()
        .padding(vertical = 13.dp)
        // Always reserve the leading-button slot height so the navbar (and
        // the title's vertical position) stays constant whether or not a
        // leading button is shown.
        .defaultMinSize(minHeight = 40.dp)

    when (titleAlignment) {
        ScreenNavBarTitleAlignment.Center -> {
            Box(modifier = barModifier, contentAlignment = Alignment.Center) {
                // Leading + trailing live in their own Row so their widths
                // don't influence the title's position.
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    LeadingButton(leadingIcon, onLeading)
                    Spacer(modifier = Modifier.weight(1f))
                    trailing()
                }

                TitleStack(title, subtitle, centered = true)
            }
        }
        ScreenNavBarTitleAlignment.Leading -> {
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = barModifier,
            ) {
                LeadingButton(leadingIcon, onLeading)
                TitleStack(title, subtitle, centered = false)
                Spacer(modifier = Modifier.weight(1f))
                trailing()
            }
        }
    }
}

@Composable
private fun LeadingButton(
    leadingIcon: ScreenNavBarLeadingIcon,
    onLeading: (() -> Unit)?,
) {
    if (onLeading != null) {
        GlassCircleButton(onClick = onLeading) {
            when (leadingIcon) {
                ScreenNavBarLeadingIcon.Back -> IconShape(
                    path = IconShapes::backArrowShapePath,
                    tint = Color.White,
                    modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
                )
                ScreenNavBarLeadingIcon.Close -> SFSymbol(
                    name = "xmark",
                    tint = Color.White,
                    fontSize = 14.sp,
                )
            }
        }
    }
}

@Composable
private fun TitleStack(title: String, subtitle: String?, centered: Boolean) {
    Column(
        horizontalAlignment = if (centered) Alignment.CenterHorizontally else Alignment.Start,
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        BasicText(
            text = title,
            style = AppTypography.appSectionHead.copy(
                color = Color.White,
                letterSpacing = 0.3.sp,
                textAlign = if (centered) TextAlign.Center else TextAlign.Start,
            ),
        )

        if (subtitle != null) {
            BasicText(
                text = subtitle,
                style = AppTypography.appCaptionMedium.copy(color = AppTheme.secondaryText),
            )
        }
    }
}
