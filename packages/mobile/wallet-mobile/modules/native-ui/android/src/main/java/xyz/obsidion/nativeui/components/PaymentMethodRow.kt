package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Components/Rows/PaymentMethodRow.swift.
 *
 * Shared building blocks used across payment-method picker screens
 * (PaymentLinkSheet, NewPayment overlays). Each row follows the same
 * `leading icon + title/subtitle + trailing` shape.
 */

@Composable
fun ChevronRight(modifier: Modifier = Modifier) {
    SFSymbol(
        name = "chevron.right",
        tint = Color.White.copy(alpha = 0.5f),
        fontSize = 12.sp,
        modifier = modifier,
    )
}

/**
 * Generic title/subtitle row used across the payments + contacts screens.
 * [disabled] dims the title/subtitle to match the "Coming soon" cards.
 * When [floatingTrailing] is true, the trailing view floats at the top-right
 * corner as an overlay (used by "Coming soon" badges) instead of sitting
 * inline and vertically centered — matching Figma 3784:1605.
 */
@Composable
fun ListRow(
    title: String,
    subtitle: String,
    disabled: Boolean = false,
    floatingTrailing: Boolean = false,
    modifier: Modifier = Modifier,
    leading: @Composable () -> Unit,
    trailing: @Composable () -> Unit,
) {
    Box(modifier = modifier.fillMaxWidth()) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            leading()

            Column(
                verticalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier.weight(1f),
            ) {
                if (disabled) {
                    BasicText(
                        text = title,
                        style = AppTypography.appCardTitleMedium.copy(color = Color(0xFF565656)),
                    )
                } else {
                    BasicText(
                        text = title,
                        style = AppTypography.appCardTitleMedium.copy(brush = AppTheme.titleTextGradient),
                    )
                }

                BasicText(
                    text = subtitle,
                    style = AppTypography.appCaption.copy(
                        color = if (disabled) Color(0xFF565656) else AppTheme.secondaryText,
                    ),
                )
            }

            if (!floatingTrailing) {
                trailing()
            }
        }

        if (floatingTrailing) {
            Box(modifier = Modifier.align(Alignment.TopEnd)) {
                trailing()
            }
        }
    }
}

/** 44dp prominent icon used by active payment-method rows. */
@Composable
fun MethodIcon(
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    Box(
        modifier = modifier
            .size(44.dp)
            .shadow(
                8.6.dp,
                CircleShape,
                ambientColor = Color.Black.copy(alpha = 0.1f),
                spotColor = Color.Black.copy(alpha = 0.1f),
            )
            .clip(CircleShape)
            .background(Color.White.copy(alpha = 0.2f)),
        contentAlignment = Alignment.Center,
    ) {
        content()
    }
}

/** 44dp dim icon used by the "Coming soon" cards. */
@Composable
fun DimMethodIcon(
    systemName: String,
    size: Dp = 18.dp,
    modifier: Modifier = Modifier,
) {
    DimMethodIconChrome(modifier = modifier) {
        SFSymbol(
            name = systemName,
            tint = Color(0xFF565656),
            fontSize = size.value.sp,
        )
    }
}

/**
 * Same chrome as [DimMethodIcon], but hosting a custom icon composable
 * (e.g. an [xyz.obsidion.nativeui.shapes.IconShape] traced from Figma) instead
 * of an SF-symbol placeholder. Uses the shared glass circle treatment with a
 * dimmer fallback color so the row still reads as disabled.
 */
@Composable
fun DimMethodIconChrome(
    modifier: Modifier = Modifier,
    icon: @Composable () -> Unit,
) {
    Box(
        modifier = modifier
            .size(44.dp)
            .liquidGlassCircle(
                fallbackColor = Color.White.copy(alpha = 0.03f),
                shadowColor = Color.Black.copy(alpha = 0.1f),
                shadowRadius = 8.6.dp,
            ),
        contentAlignment = Alignment.Center,
    ) {
        icon()
    }
}

/** Purple→cyan gradient pill used as the trailing chip on "Coming soon" rows. */
@Composable
fun ComingSoonPill(modifier: Modifier = Modifier) {
    BasicText(
        text = "Coming soon",
        style = AppTypography.appCaptionMedium.copy(color = Color.White),
        modifier = modifier
            .clip(CircleShape)
            .background(AppTheme.purpleCyanGradient)
            .padding(horizontal = 6.dp, vertical = 2.dp),
    )
}

/**
 * Wraps a row in the standard semi-transparent card chrome (white at 5%
 * opacity, 12dp corner radius, 12dp padding, 4dp vertical inset).
 */
@Composable
fun PaymentCard(
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .cardContainer()
            .padding(12.dp)
            .padding(vertical = 4.dp),
    ) {
        content()
    }
}
