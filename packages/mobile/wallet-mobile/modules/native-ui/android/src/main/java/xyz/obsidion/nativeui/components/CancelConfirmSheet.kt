package xyz.obsidion.nativeui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Components/Modal/CancelConfirmSheet.swift.
 *
 * Activity-row Cancel disclosure sheet. Presented when the user taps Cancel
 * on a stuck pending tx in the activity detail view. Confirming fires
 * [onConfirm], which the host hook (`useActivityRowRemediation`) translates
 * into `wallet.proveCancel(originalTxHash)` →
 * `txLifecycleService.startRace(_, 'cancel', _, 2.5)`.
 *
 * @param estimatedFee e.g. "$0.04" — computed React-side, passed in.
 * @param flowKind original-flow kind; drives kind-aware copy across the
 *   title, primary button, and disclaimer.
 */
@Composable
fun CancelConfirmSheet(
    estimatedFee: String,
    flowKind: ActivityTxFlowKind = ActivityTxFlowKind.Send,
    modifier: Modifier = Modifier,
    onConfirm: () -> Unit,
    onClose: () -> Unit,
) {
    val titleText = when (flowKind) {
        ActivityTxFlowKind.Send -> "Cancel payment?"
        ActivityTxFlowKind.Withdraw -> "Cancel withdrawal?"
        ActivityTxFlowKind.PaylinkCreate -> "Cancel paylink?"
    }
    val primaryButtonText = when (flowKind) {
        ActivityTxFlowKind.Send -> "Cancel payment"
        ActivityTxFlowKind.Withdraw -> "Cancel withdrawal"
        ActivityTxFlowKind.PaylinkCreate -> "Cancel paylink"
    }
    val disclaimerText = when (flowKind) {
        ActivityTxFlowKind.Send ->
            "Your payment may still go through. Cancellation needs a few seconds to prove first."
        ActivityTxFlowKind.Withdraw ->
            "Your withdrawal may still mine. The L1 redeem won't be attempted if the cancel succeeds."
        ActivityTxFlowKind.PaylinkCreate ->
            "The paylink may still be created. If the cancel succeeds, the link won't be valid."
    }

    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 24.dp, end = 24.dp, top = 8.dp, bottom = 24.dp),
    ) {
        SheetDragHandle()

        BasicText(
            text = titleText,
            style = AppTypography.appSectionHead.copy(color = AppTheme.primaryText),
        )

        // Constrain the fee string so a long React-side payload doesn't wrap
        // awkwardly or push the explainer copy below. Two-line cap with tail
        // truncation preserves the prefix "Cancelling costs ~".
        BasicText(
            text = "Cancelling costs ~$estimatedFee in fees.",
            style = AppTypography.appBody.copy(color = AppTheme.secondaryText),
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )

        BasicText(
            text = disclaimerText,
            style = AppTypography.appBody.copy(color = AppTheme.secondaryText),
        )

        Spacer(modifier = Modifier.height(8.dp))

        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            DestructiveActionButton(
                title = primaryButtonText,
                identifier = "cancel-confirm-primary",
                action = onConfirm,
            )
            PrimaryGradientButton(
                title = "Keep waiting",
                style = PrimaryButtonStyle.Dark,
                onClick = onClose,
            )
        }
    }
}
