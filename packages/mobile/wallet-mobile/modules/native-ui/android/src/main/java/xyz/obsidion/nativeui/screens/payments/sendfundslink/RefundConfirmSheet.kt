package xyz.obsidion.nativeui.screens.payments.sendfundslink

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.components.ConfirmationSheetDetailRow
import xyz.obsidion.nativeui.components.ConfirmationSheetHeader
import xyz.obsidion.nativeui.components.ConfirmationSheetPartyCard
import xyz.obsidion.nativeui.components.ConfirmationSheetSectionLabel
import xyz.obsidion.nativeui.components.GradientInitialAvatar
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.components.SheetDragHandle
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of ios/Screens/Payments/SendFundsLink/RefundConfirmSheet.swift.
 *
 * Confirmation surface shown before a from-history paylink refund proves.
 * Rendered inline by [SendFundsLinkContentView]'s `refund-confirm` step as a
 * floating bottom card over a 75% dim — the same chrome as
 * [PaylinkAnimationSheet], so the refund flow reads like the create flow.
 * (Not a system sheet: matches the iOS decision to render inline because
 * presenting one in the same transaction the overlay becomes visible was
 * unreliable.)
 *
 * @param amount Pre-formatted amount string from the tapped row (e.g. "-$25.00").
 */
@Composable
fun RefundConfirmSheet(
    amount: String,
    onClose: () -> Unit = {},
    onConfirm: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier.fillMaxSize()) {
        // 75% dim; tapping it closes the sheet.
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xFF030303).copy(alpha = 0.75f))
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                ) { onClose() },
        )

        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .padding(horizontal = 24.dp)
                .padding(bottom = 24.dp)
                .clip(RoundedCornerShape(24.dp))
                .background(AppTheme.sheetSurface)
                .testTag("refund-confirm-sheet"),
        ) {
            Column(
                verticalArrangement = Arrangement.spacedBy(24.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(24.dp),
            ) {
                ConfirmationSheetHeader(title = "Confirm refund", onClose = onClose)

                Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                    AmountBlock(amount)

                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(1.dp)
                            .background(AppTheme.divider),
                    )

                    DetailsBlock()
                }

                PrimaryGradientButton(
                    title = "Reclaim funds",
                    modifier = Modifier.testTag("refund-confirm-reclaim-cta"),
                    onClick = onConfirm,
                )
            }

            Box(modifier = Modifier.align(Alignment.TopCenter).padding(top = 8.dp)) {
                SheetDragHandle(opacity = 0.3f)
            }
        }
    }
}

// MARK: - Amount card

@Composable
private fun AmountBlock(amount: String) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        ConfirmationSheetSectionLabel("Reclaiming")
        ConfirmationSheetPartyCard(
            name = "Your wallet",
            handle = "Funds returned to you",
            trailingText = displayAmount(amount),
        ) {
            GradientInitialAvatar(
                name = "Y",
                colors = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
                size = 44.dp,
                ringed = true,
            )
        }
    }
}

// MARK: - Details

@Composable
private fun DetailsBlock() {
    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        ConfirmationSheetDetailRow(label = "To", value = "Your wallet")
        ConfirmationSheetDetailRow(label = "Fees", value = "Free")
    }
}

// MARK: - Helpers

/**
 * Strip a leading "-" from the row's formatted amount: the refund is a credit
 * back to the user, so it reads as a positive reclaim.
 */
private fun displayAmount(amount: String): String =
    if (amount.startsWith("-")) amount.drop(1) else amount
