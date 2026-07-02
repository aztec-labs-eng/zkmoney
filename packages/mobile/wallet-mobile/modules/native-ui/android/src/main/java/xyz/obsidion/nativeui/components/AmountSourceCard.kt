package xyz.obsidion.nativeui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Components/Cards/AmountSourceCard.swift.
 *
 * Amount-entry source card. Top row is "From:" + balance, bottom row is the
 * sender avatar + name/handle + an amount slot. The amount slot is a
 * composable so callers plug in either a read-only text or an editable field
 * without forking the layout.
 * Asset mapping: iOS imageset "usdc-logo" → R.drawable.usdc_logo.
 */
@Composable
fun AmountSourceCard(
    senderName: String,
    senderHandle: String,
    senderAvatarColors: List<Color>,
    balance: Double,
    modifier: Modifier = Modifier,
    amount: @Composable () -> Unit,
) {
    val shape = RoundedCornerShape(12.dp)
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = modifier
            .fillMaxWidth()
            .shadow(
                22.4.dp,
                shape,
                ambientColor = Color.Black.copy(alpha = 0.05f),
                spotColor = Color.Black.copy(alpha = 0.05f),
            )
            .clip(shape)
            .background(Color.White.copy(alpha = 0.1f))
            .padding(16.dp),
    ) {
        Row(modifier = Modifier.fillMaxWidth()) {
            BasicText(
                text = "From:",
                style = AppTypography.appCaptionMedium.copy(
                    letterSpacing = (-0.132).sp,
                    color = AppTheme.secondaryText,
                ),
            )
            Spacer(modifier = Modifier.weight(1f))
            Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                BasicText(
                    text = "Balance:",
                    style = AppTypography.appCaptionMedium.copy(
                        letterSpacing = (-0.132).sp,
                        color = AppTheme.secondaryText,
                    ),
                )
                BasicText(
                    text = formatTwoPartyBalance(balance),
                    style = AppTypography.appCaptionMedium.copy(
                        letterSpacing = (-0.132).sp,
                        color = AppTheme.secondaryText,
                    ),
                )
            }
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            AmountSourceAvatar(name = senderName, colors = senderAvatarColors, size = 40.dp)

            Column {
                BasicText(
                    text = senderName,
                    style = AppTypography.appCardTitle.copy(
                        letterSpacing = 0.3.sp,
                        color = AppTheme.primaryText,
                    ),
                )
                BasicText(
                    text = senderHandle,
                    style = AppTypography.appCaptionMedium.copy(color = AppTheme.secondaryText),
                )
            }

            Spacer(modifier = Modifier.weight(1f))

            amount()
        }
    }
}

data class TransferAmountPerson(
    val name: String,
    val handle: String,
    val imageUrl: String? = null,
    val avatarColors: List<Color> = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
)

/**
 * Stacked From/To amount card used by onchain transfer-style amount entry.
 * It mirrors the send/request card proportions while allowing wallet image
 * avatars and plain role labels from Figma.
 *
 * NOTE: SwiftUI's `AsyncImage` remote avatar has no dependency-free Compose
 * analogue in this module (no Coil), so [TransferAmountPerson.imageUrl] falls
 * back to the gradient-initial avatar. // TODO(remote-avatar): wire an image
 * loader when the screens land.
 */
@Composable
fun TransferAmountCard(
    roleLabel: String,
    person: TransferAmountPerson,
    balanceText: String? = null,
    balanceLoading: Boolean = false,
    showsBalanceTokenIcon: Boolean = false,
    amountColor: Color = AppTheme.primaryText,
    amountCaption: String? = null,
    cornerStyle: TwoPartyCardCornerStyle = TwoPartyCardCornerStyle.AllRounded,
    modifier: Modifier = Modifier,
    amount: @Composable () -> Unit,
) {
    val shape = twoPartyCardShape(cornerStyle)

    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = modifier
            .fillMaxWidth()
            .shadow(
                22.4.dp,
                shape,
                ambientColor = Color.Black.copy(alpha = 0.05f),
                spotColor = Color.Black.copy(alpha = 0.05f),
            )
            .clip(shape)
            .background(Color.White.copy(alpha = 0.1f))
            .padding(16.dp),
    ) {
        // Header row
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            BasicText(
                text = roleLabel,
                style = AppTypography.appCaptionMedium.copy(
                    letterSpacing = (-0.132).sp,
                    color = AppTheme.secondaryText,
                ),
            )

            Spacer(modifier = Modifier.weight(1f))

            Row(
                horizontalArrangement = Arrangement.spacedBy(2.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(
                    text = "Balance:",
                    style = AppTypography.appCaptionMedium.copy(
                        letterSpacing = (-0.132).sp,
                        color = AppTheme.secondaryText,
                    ),
                )

                if (balanceLoading) {
                    RotatingSpinnerIcon(size = 10.dp, color = AppTheme.secondaryText)
                } else {
                    BasicText(
                        text = balanceText ?: "$0",
                        style = AppTypography.appCaptionMedium.copy(
                            letterSpacing = (-0.132).sp,
                            color = AppTheme.secondaryText,
                        ),
                    )
                }

                if (showsBalanceTokenIcon) {
                    Image(
                        painter = painterResource(R.drawable.usdc_logo),
                        contentDescription = null,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.size(9.6.dp).clip(CircleShape),
                    )
                }
            }
        }

        // Person + amount row
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .height(40.dp),
        ) {
            GradientInitialAvatar(
                name = person.name,
                colors = person.avatarColors,
                size = 40.dp,
            )

            Column(modifier = Modifier.weight(1f, fill = false)) {
                BasicText(
                    text = person.name,
                    style = AppTypography.appCardTitle.copy(
                        letterSpacing = 0.3.sp,
                        color = AppTheme.primaryText,
                    ),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                BasicText(
                    text = person.handle,
                    style = AppTypography.appCaptionMedium.copy(color = AppTheme.secondaryText),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            Spacer(modifier = Modifier.weight(1f))

            Column(horizontalAlignment = Alignment.End) {
                amount()

                if (amountCaption != null) {
                    BasicText(
                        text = amountCaption,
                        style = AppTypography.appMicro.copy(
                            letterSpacing = (-0.121).sp,
                            color = amountColor,
                        ),
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

@Composable
private fun AmountSourceAvatar(name: String, colors: List<Color>, size: Dp) {
    val initial = (name.firstOrNull()?.toString() ?: "?").uppercase()
    Box(
        modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(Brush.linearGradient(colors = colors.forGradient())),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            text = initial,
            style = TextStyle(
                fontFamily = AppFonts.inter,
                fontSize = (size * 0.42f).value.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color.White,
            ),
        )
    }
}
