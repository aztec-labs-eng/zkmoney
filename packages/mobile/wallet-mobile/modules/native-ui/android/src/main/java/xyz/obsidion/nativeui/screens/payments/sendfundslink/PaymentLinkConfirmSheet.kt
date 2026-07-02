package xyz.obsidion.nativeui.screens.payments.sendfundslink

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.components.ConfirmationSheetDetailRow
import xyz.obsidion.nativeui.components.ConfirmationSheetHeader
import xyz.obsidion.nativeui.components.ConfirmationSheetPartyCard
import xyz.obsidion.nativeui.components.ConfirmationSheetSectionLabel
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.components.SheetDragHandle
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import java.util.Locale

/**
 * Kotlin port of ios/Screens/Payments/SendFundsLink/PaymentLinkConfirmSheet.swift.
 *
 * Confirmation surface shown after the user taps "Create link". Layers on top
 * of the amount-entry view rather than replacing it — host it in a
 * [xyz.obsidion.nativeui.components.FloatingSheet] (the Android analogue of
 * the iOS system `.sheet()` presentation).
 */
@Composable
fun PaymentLinkConfirmSheet(
    draft: PaymentLinkDraft,
    onClose: () -> Unit = {},
    onCreateAndCopy: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp)
            .padding(bottom = 24.dp)
            .testTag("paylink-confirm-sheet"),
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 16.dp),
        ) {
            SheetDragHandle(opacity = 0.3f)
        }

        ConfirmationSheetHeader(title = "Confirm & create link", onClose = onClose)

        Column(
            verticalArrangement = Arrangement.spacedBy(24.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 8.dp),
        ) {
            // MARK: From card
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                ConfirmationSheetSectionLabel("From")
                ConfirmationSheetPartyCard(
                    name = draft.senderName,
                    handle = draft.senderHandle,
                    trailingText = formattedAmount(draft.amount),
                ) {
                    ConfirmAvatar(name = draft.senderName)
                }
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(1.dp)
                    .background(AppTheme.divider),
            )

            // MARK: Details
            Column(
                verticalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                if (draft.isProtected) {
                    ConfirmationSheetDetailRow(label = "Claim method", value = draft.bindingType.label)
                    ConfirmationSheetDetailRow(label = "Claimable by", value = draft.bindingValue)
                } else {
                    ConfirmationSheetDetailRow(label = "Claim method", value = "Open link")
                }
                ConfirmationSheetDetailRow(label = "Expires", value = draft.expiration.shortLabel)
                ConfirmationSheetDetailRow(label = "Fees", value = "Free")
            }
        }

        PrimaryGradientButton(
            title = "Create & copy link",
            onClick = onCreateAndCopy,
            modifier = Modifier.testTag("paylink-confirm-create-cta"),
        )
    }
}

/** Mirrors the iOS NumberFormatter currency treatment: "-$25.00". */
private fun formattedAmount(amount: Double): String =
    "-$" + String.format(Locale.US, "%,.2f", amount)

// MARK: - Confirm-sheet avatar (gradient ring around the inner circle)

@Composable
private fun ConfirmAvatar(name: String) {
    val initial = (name.firstOrNull()?.toString() ?: "?").uppercase()
    val gradient = Brush.linearGradient(
        colors = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
    )

    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(44.dp)
            .border(1.7.dp, gradient, CircleShape),
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(38.dp)
                .clip(CircleShape)
                .background(gradient),
        ) {
            BasicText(
                text = initial,
                style = AppTypography.appCardTitle.copy(color = Color.White),
            )
        }
    }
}
