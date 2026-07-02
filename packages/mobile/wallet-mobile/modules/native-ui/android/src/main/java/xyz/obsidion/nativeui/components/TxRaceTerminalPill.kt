package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Components/Transactions/TxRaceTerminalPill.swift —
 * terminal-state pill rendered for a Cancel race.
 */

/**
 * Race-leg classification. On iOS this enum lives in
 * Screens/Activity/TransactionDetail/ActivityTxDetailModels.swift; it is
 * defined here until the screens port lands. Raw values match the wire.
 */
enum class ActivityTxLegKind(val rawValue: String) {
    Send("send"),
    Cancel("cancel"),
    ;

    companion object {
        fun fromRaw(raw: String): ActivityTxLegKind? = entries.firstOrNull { it.rawValue == raw }
    }
}

/**
 * Original-flow kind classification. On iOS this enum lives in
 * Screens/Activity/TransactionDetail/ActivityTxDetailModels.swift; it is
 * defined here until the screens port lands. Raw values match the wire.
 */
enum class ActivityTxFlowKind(val rawValue: String) {
    Send("send"),
    Withdraw("withdraw"),
    PaylinkCreate("paylink-create"),
    ;

    companion object {
        fun fromRaw(raw: String): ActivityTxFlowKind? = entries.firstOrNull { it.rawValue == raw }
    }
}

/**
 * String mirror of `TxRaceErrorReason` from `proving-progress`. Decoded from
 * the wire prop so [TxRaceTerminalPill] doesn't need a TS-side dep.
 */
enum class TxRaceErrorReasonString(val rawValue: String) {
    SubmitRejectedOther("submit-rejected-other"),
    SubmitRejectedDuplicateNullifierUnknown("submit-rejected-duplicate-nullifier-unknown"),
    OriginalTxExpired("original-tx-expired"),
    ;

    companion object {
        fun fromRaw(raw: String): TxRaceErrorReasonString? = entries.firstOrNull { it.rawValue == raw }
    }
}

/**
 * Two callsites:
 *
 * 1. **Send screen** — [CancelledLocal] is shown briefly when a local-prove
 *    cancel succeeds, then auto-dismissed by the surrounding overlay.
 * 2. **Activity-row detail sheet** — every other case; each terminal state ×
 *    kind combination from `proving-progress` has a dedicated render so a
 *    future terminal-state addition fails the exhaustive `when`.
 */
sealed class TxRaceTerminalKind {
    /** send-screen local-prove cancel success. Green check. */
    data object CancelledLocal : TxRaceTerminalKind()

    /** Cancel replacement leg mined first. Renders "Payment cancelled" (kind-aware). */
    data class MinedAsReplacement(
        val kind: ActivityTxLegKind,
        val flow: ActivityTxFlowKind,
    ) : TxRaceTerminalKind()

    /**
     * Original mined first; cancel replacement lost. Amber, "Payment went
     * through. Cancellation didn't make it in time." with optional [viewTxLink].
     */
    data class MinedAsOriginal(
        val kind: ActivityTxLegKind,
        val flow: ActivityTxFlowKind,
        val viewTxLink: String?,
    ) : TxRaceTerminalKind()

    /**
     * Original was already mined when proveCancel ran; no replacement was
     * submitted, no fee charged. Amber "Payment was already sent."
     */
    data class AlreadyMinedSkip(
        val kind: ActivityTxLegKind,
        val flow: ActivityTxFlowKind,
    ) : TxRaceTerminalKind()

    /**
     * Both legs reached non-success terminal state. Red copy with a
     * "View details" link.
     */
    data object BothFailed : TxRaceTerminalKind()

    /** `submit-error` with a reason-specific subcopy; `null` reason renders the fallback. */
    data class SubmitError(val reason: TxRaceErrorReasonString?) : TxRaceTerminalKind()

    /** Polling timed out without resolving. Grey "Still pending — check Activity later". */
    data object StillPending : TxRaceTerminalKind()
}

@Composable
fun TxRaceTerminalPill(
    kind: TxRaceTerminalKind,
    onViewTx: (() -> Unit)? = null,
    onViewDetails: (() -> Unit)? = null,
    onRetry: (() -> Unit)? = null,
    /**
     * True when the original tx is still pending; gates the Retry button on
     * `submit-rejected-other`.
     */
    originalStillPending: Boolean = false,
    modifier: Modifier = Modifier,
) {
    when (kind) {
        TxRaceTerminalKind.CancelledLocal -> PillRow(
            icon = "checkmark.circle.fill",
            tint = AppTheme.accentGreen,
            text = "Cancelling… your inputs are kept",
            modifier = modifier,
        )

        is TxRaceTerminalKind.MinedAsReplacement -> PillRow(
            icon = "checkmark.seal.fill",
            tint = AppTheme.accentGreen,
            text = txRaceCancelledTitle(kind.flow),
            modifier = modifier,
        )

        is TxRaceTerminalKind.MinedAsOriginal -> PillRow(
            icon = "exclamationmark.circle.fill",
            tint = AppTheme.accentAmber,
            text = txRaceMinedAsOriginalText(kind.flow),
            modifier = modifier,
        ) {
            if (onViewTx != null) {
                LinkButton(
                    label = "View tx",
                    color = AppTheme.accentAmber,
                    testTag = "tx-race-view-tx",
                    action = onViewTx,
                )
            }
        }

        is TxRaceTerminalKind.AlreadyMinedSkip -> PillRow(
            icon = "info.circle.fill",
            tint = AppTheme.accentAmber,
            text = txRaceAlreadyMinedText(kind.flow),
            modifier = modifier,
        )

        TxRaceTerminalKind.BothFailed -> PillRow(
            icon = "exclamationmark.octagon.fill",
            tint = AppTheme.accentPink,
            text = "Something went wrong. Neither your payment nor the cancellation completed. No funds were moved.",
            modifier = modifier,
        ) {
            if (onViewDetails != null) {
                LinkButton(
                    label = "View details",
                    color = AppTheme.accentPink,
                    testTag = "tx-race-view-details",
                    action = onViewDetails,
                )
            }
        }

        is TxRaceTerminalKind.SubmitError -> when (kind.reason) {
            TxRaceErrorReasonString.SubmitRejectedOther -> PillRow(
                icon = "exclamationmark.triangle.fill",
                tint = AppTheme.accentAmber,
                text = "Cancellation couldn't be submitted (network error). The payment may still go through.",
                modifier = modifier,
            ) {
                if (originalStillPending && onRetry != null) {
                    LinkButton(
                        label = "Retry",
                        color = AppTheme.accentAmber,
                        testTag = "tx-race-retry",
                        action = onRetry,
                    )
                }
            }
            TxRaceErrorReasonString.SubmitRejectedDuplicateNullifierUnknown -> PillRow(
                icon = "hourglass",
                tint = AppTheme.accentBlueGrey,
                text = "Cancellation conflicted with another tx. Checking outcome…",
                modifier = modifier,
            )
            TxRaceErrorReasonString.OriginalTxExpired -> PillRow(
                icon = "xmark.octagon.fill",
                tint = AppTheme.accentPink,
                text = "This payment expired before it could be processed. No funds moved.",
                modifier = modifier,
            )
            null -> PillRow(
                icon = "exclamationmark.triangle.fill",
                tint = AppTheme.accentPink,
                text = "Cancellation failed (network error).",
                modifier = modifier,
            )
        }

        TxRaceTerminalKind.StillPending -> PillRow(
            icon = "clock.fill",
            tint = AppTheme.secondaryText,
            text = "Still pending — check Activity later",
            modifier = modifier,
        )
    }
}

// MARK: - Row builders

@Composable
private fun PillRow(
    icon: String,
    tint: Color,
    text: String,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Top,
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(tint.copy(alpha = 0.15f))
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        SFSymbol(
            name = icon,
            tint = tint,
            fontSize = 18.sp,
            fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold,
        )
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            BasicText(
                text = text,
                style = AppTypography.appBody.copy(color = AppTheme.primaryText),
            )
            trailing?.invoke()
        }
        Spacer(modifier = Modifier.weight(1f))
    }
}

@Composable
private fun LinkButton(
    label: String,
    color: Color,
    testTag: String,
    action: () -> Unit,
) {
    BasicText(
        text = label,
        style = AppTypography.appCaptionMedium.copy(
            color = color,
            textDecoration = TextDecoration.Underline,
        ),
        modifier = Modifier
            .scaleClickable(onClick = action)
            .testTag(testTag),
    )
}

// MARK: - kind-aware copy
//
// Top-level so callers can render identical copy outside the pill (e.g. for
// analytics labels or alerts) without instantiating it.

fun txRaceCancelledTitle(flow: ActivityTxFlowKind): String = when (flow) {
    ActivityTxFlowKind.Send -> "Payment cancelled"
    ActivityTxFlowKind.Withdraw -> "Withdrawal cancelled"
    ActivityTxFlowKind.PaylinkCreate -> "Paylink cancelled"
}

fun txRaceMinedAsOriginalText(flow: ActivityTxFlowKind): String = when (flow) {
    ActivityTxFlowKind.Send -> "Payment went through. Cancellation didn't make it in time."
    ActivityTxFlowKind.Withdraw -> "Withdrawal went through. Cancellation didn't make it in time."
    ActivityTxFlowKind.PaylinkCreate -> "Paylink was created. Cancellation didn't make it in time."
}

fun txRaceAlreadyMinedText(flow: ActivityTxFlowKind): String = when (flow) {
    ActivityTxFlowKind.Send -> "Payment was already sent."
    ActivityTxFlowKind.Withdraw -> "Withdrawal was already submitted."
    ActivityTxFlowKind.PaylinkCreate -> "Paylink was already created."
}
