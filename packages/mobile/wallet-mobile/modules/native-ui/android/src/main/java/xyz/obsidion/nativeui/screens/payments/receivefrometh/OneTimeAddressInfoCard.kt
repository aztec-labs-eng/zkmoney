package xyz.obsidion.nativeui.screens.payments.receivefrometh

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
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
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of ios/Screens/Payments/ReceiveFromEth/OneTimeAddressInfoCard.swift.
 *
 * The shared "Risk of loss / changes every time / keep single use" info card.
 * Rendered both as the "Additional information" section on the
 * Receive-from-an-Ethereum-address screen (Figma node 7406:7052) and inside
 * the first-tap warning sheet (Figma node 7458:8078). Keeping the three
 * one-time-address points in one place means the screen and the warning sheet
 * can never drift apart.
 */
@Composable
fun OneTimeAddressInfoCard(modifier: Modifier = Modifier) {
    Column(
        verticalArrangement = Arrangement.spacedBy(32.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(AppTheme.cardSurface)
            .padding(horizontal = 12.dp, vertical = 16.dp),
    ) {
        // TODO(svg-asset: icon-coins-line) — glyph placeholder until traced.
        InfoPoint(
            iconGlyph = "$",
            title = "Risk of loss",
            body = "Only send USDC on Ethereum (ERC20). Sending wrong requires manual recovery.",
        )
        // TODO(svg-asset: icon-reset-left-line) — glyph placeholder until traced.
        InfoPoint(
            iconGlyph = "⟲",
            title = "This address changes every time",
            body = "A new address is generated each time you open this screen. Don't save it for future use.",
        )
        // TODO(svg-asset: icon-shield-check-line) — glyph placeholder until traced.
        InfoPoint(
            iconGlyph = "✓",
            title = "Keep it single use",
            body = "Sending to this address more than once reduces your privacy. Use it only one time.",
        )
    }
}

@Composable
private fun InfoPoint(iconGlyph: String, title: String, body: String) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(
            modifier = Modifier
                .size(48.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.1f)),
            contentAlignment = Alignment.Center,
        ) {
            BasicText(
                text = iconGlyph,
                style = TextStyle(
                    fontSize = 18.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White,
                ),
            )
        }

        Column(
            verticalArrangement = Arrangement.spacedBy(2.dp),
            modifier = Modifier.weight(1f),
        ) {
            BasicText(
                text = title,
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = AppTheme.primaryText,
                ),
            )
            BasicText(
                text = body,
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 12.sp,
                    color = AppTheme.secondaryText,
                ),
            )
        }
    }
}
