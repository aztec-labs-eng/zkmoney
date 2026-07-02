package xyz.obsidion.nativeui.screens.activity.transactiondetail

import androidx.compose.ui.graphics.Color
import xyz.obsidion.nativeui.components.ActivityTxFlowKind
import xyz.obsidion.nativeui.components.ActivityTxLegKind
import xyz.obsidion.nativeui.components.HomeTransaction
import xyz.obsidion.nativeui.components.HomeTransactionKind
import xyz.obsidion.nativeui.components.TimestampDisplay
import xyz.obsidion.nativeui.components.TxRaceTerminalKind
import xyz.obsidion.nativeui.models.PaymentContact
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of ios/Screens/Activity/TransactionDetail/ActivityTxDetailModels.swift.
 *
 * Note: `ActivityTxLegKind`, `ActivityTxFlowKind`, and `TxRaceErrorReasonString`
 * were already ported into components/TxRaceTerminalPill.kt (they landed with
 * the pill before the screens port) — they are imported from there, not
 * redefined.
 */
enum class ActivityTxKind {
    Deposit, // L1 → L2
    Withdrawal, // L2 → L1
    TransferSent, // L2 → L2, outgoing
    TransferReceived, // L2 → L2, incoming
    Paylink, // shared payment link awaiting/claimed
    IncomingRequest, // contact asking the user to pay — hero shows their avatar
}

enum class ActivityTxStepStatus { Done, Active, Upcoming }

data class ActivityTxStep(
    val label: String,
    val status: ActivityTxStepStatus,
    val trailing: String? = null,
)

sealed class ActivityTxState {
    data class Pending(val progress: Double, val timeRemaining: String) : ActivityTxState()
    data object Completed : ActivityTxState()
    data object AwaitingClaim : ActivityTxState()

    /**
     * User-initiated cancel race resolved — the tx didn't mine. Renders a
     * muted gray-red "Cancelled" pill (no-op outcome from the user's
     * perspective, mapped from `QueueStatus.CANCELLED`).
     */
    data object Cancelled : ActivityTxState()

    /**
     * Cancel/speed-up race resolved with a successor mining the same effect.
     * Renders a green "Replaced" pill (the user's intended outcome was
     * satisfied, mapped from `QueueStatus.REPLACED`).
     */
    data object Replaced : ActivityTxState()
}

/**
 * What the bottom of the detail sheet renders. `None` keeps the sheet bare
 * (used for confirmed receives and any other completed-state surface where
 * there's nothing for the user to act on).
 */
enum class ActivityTxBottomAction {
    CancelRequest, // "Cancel request"
    CancelReclaim, // "Cancel & reclaim funds" (paylink awaiting claim)
    AcceptDecline, // dual Decline / Accept buttons
    ViewOnEtherscan, // Explorer CTA for bridge deposit/withdraw detail sheets
    None,
}

data class ActivityTxAvatar(
    val name: String,
    val colors: List<Color>,
)

data class ActivityTxInfoRow(
    val label: String,
    val value: String,
    val opensExplorer: Boolean = false,
)

data class ActivityTxPaylinkInfo(
    val claimURL: String, // e.g. "claim.zk.money/TqJhPA29zWKU5"
    val claimURLSuffix: String, // e.g. "(...)"
    val claimMethod: String, // e.g. "X handle" / "Open link"
    val claimableBy: String, // e.g. "@michaelliot"; empty when unprotected
    val createdAt: String, // e.g. "25-02-2026 20:54:26"
    val expirationStatus: String, // e.g. "Expires in 3 days · 16 Feb, 16:42"
    /**
     * Creator-side refund eligibility. When true the detail sheet shows an
     * enabled "Reclaim funds" CTA; when false it shows a disabled CTA with
     * [refundDisabledReason].
     */
    val refundEligible: Boolean = false,
    val refundLabel: String? = null,
    val refundDisabledReason: String? = null,
    /**
     * Coarse claim-lifecycle state for the status pill. Null for legacy rows
     * whose DTO predates the field.
     */
    val paylinkStatus: PaylinkStatusKind? = null,
)

/**
 * Claim-lifecycle state for a sent paylink, mirrored from the wire DTO's
 * `paylinkStatus` string. Drives the status pill's label, icon, and accent.
 */
enum class PaylinkStatusKind(val rawValue: String) {
    AwaitingClaim("awaitingClaim"),
    Claimed("claimed"),
    Refunded("refunded"),
    Expired("expired"),
    ;

    companion object {
        /** Lenient decode from the optional wire string; null for missing/unknown. */
        fun fromWire(wire: String?): PaylinkStatusKind? =
            wire?.let { raw -> entries.firstOrNull { it.rawValue == raw } }
    }

    val label: String
        get() = when (this) {
            AwaitingClaim -> "Awaiting claim"
            Claimed -> "Claimed"
            Refunded -> "Refunded"
            Expired -> "Expired"
        }

    /** SF Symbol name (iOS parity; map through SFSymbols on use). */
    val icon: String
        get() = when (this) {
            AwaitingClaim -> "clock.fill"
            Claimed -> "checkmark.circle.fill"
            Refunded -> "arrow.uturn.backward.circle.fill"
            Expired -> "exclamationmark.circle.fill"
        }

    val accent: Color
        get() = when (this) {
            AwaitingClaim -> AppTheme.accentGold
            Claimed -> AppTheme.accentGreen
            Refunded -> Color.White
            Expired -> AppTheme.accentPink
        }
}

/**
 * Compact row model for a cancel-leg sibling under the original tx.
 * Rendered smaller and indented in the detail sheet.
 */
data class ActivityTxLegRow(
    val id: String,
    val leg: ActivityTxLegKind,
    val state: ActivityTxState,
)

enum class ActivityTxHighLevelStatus(val rawValue: String) {
    Pending("pending"),
    Successful("successful"),
    Failed("failed"),
    Cancelled("cancelled"),
    Replaced("replaced"),
    ;

    companion object {
        fun fromRaw(raw: String): ActivityTxHighLevelStatus? =
            entries.firstOrNull { it.rawValue == raw }
    }
}

enum class ProvingPhase(val rawValue: String) {
    Preparing("preparing"),
    Submitting("submitting"),
    Racing("racing"),
    ;

    companion object {
        fun fromRaw(raw: String): ProvingPhase? = entries.firstOrNull { it.rawValue == raw }
    }
}

/**
 * Remediation state. Mirrors the `useActivityRowRemediation` hook surface so
 * the native layer binds directly without re-deriving state.
 */
data class RowRemediationState(
    /** 'cancel' | null. Drives the in-flight spinner UI. */
    val inFlight: ActivityTxLegKind? = null,
    /**
     * Pre-submit interim state. Preparing while the cancel tx is locally
     * proven; Submitting while node.sendTx is in flight; Racing once on-chain;
     * null otherwise. Distinguishes the "Preparing cancellation…" copy from
     * "Cancelling…".
     */
    val provingPhase: ProvingPhase? = null,
    /**
     * Terminal classification once the race resolves. null → button + pill
     * hidden; non-null → pill rendered, button hidden.
     */
    val terminalKind: TxRaceTerminalKind? = null,
    /** Transitional copy override during racing. */
    val transitionalCopy: String? = null,
    /** "$0.04" estimated fiat fee for the Cancel action. */
    val cancelFeeEstimate: String = "—",
    /** Gates the Retry button on `submit-rejected-other`. */
    val originalStillPending: Boolean = false,
    /**
     * Replacement-leg tx hash — shown as a "Cancelled by Tx ID" info row when
     * the cancel race terminalized as `mined-as-replacement`.
     */
    val replacementTxHash: String? = null,
    /**
     * Precise eligibility flag; the Cancel button stays on the coarse
     * `canShowCancel`, but the eligibility microcopy gates on this.
     */
    val canCancel: Boolean = false,
)

data class ActivityTxDetail(
    val id: String,
    val kind: ActivityTxKind,
    val counterparty: String,
    val amount: String,
    val createdOn: String,
    val transactionId: String,
    val state: ActivityTxState,
    val steps: List<ActivityTxStep>,
    val paylink: ActivityTxPaylinkInfo? = null,
    /**
     * Override the default "Created on / Transaction ID" rows. Used by
     * paylink + chat-tap flows to surface custom rows (From / Claim method / …).
     */
    val infoRowsOverride: List<ActivityTxInfoRow>? = null,
    /**
     * Optional one-row "Status" table rendered below the info table — used
     * for pending requests ("Pending, expires in 3 days").
     */
    val pendingStatus: String? = null,
    /** Avatar shown in the hero in place of the SF Symbol icon. */
    val heroAvatar: ActivityTxAvatar? = null,
    /** Subtitle override for the hero (e.g. "Cypher Girl is requesting"). */
    val heroSubtitleOverride: String? = null,
    /**
     * Full contact identity attached to this row (when the counterparty
     * resolves to a saved contact). Tapping the identity card fires
     * `onShowContact` up to React.
     */
    val contact: PaymentContact? = null,
    /** What the bottom of the sheet renders; null derives from kind + state. */
    val bottomAction: ActivityTxBottomAction? = null,
    /** Optional explorer URL for bridge transaction detail CTAs. */
    val explorerUrl: String? = null,
    /** Race-leg classification for this row. */
    val leg: ActivityTxLegKind = ActivityTxLegKind.Send,
    /** Original-flow kind; drives kind-aware copy. */
    val flowKind: ActivityTxFlowKind = ActivityTxFlowKind.Send,
    /** Whether the row should expose the Cancel affordance (computed React-side). */
    val canShowCancel: Boolean = false,
    /** Sibling cancel-leg rows to render under the original tx. */
    val legs: List<ActivityTxLegRow> = emptyList(),
    /** Remediation state — Cancel button + disclosure sheet + terminal pill. */
    val remediation: RowRemediationState? = null,
    /** High-level pill rendered at the top of the detail sheet. */
    val highLevelStatus: ActivityTxHighLevelStatus? = null,
) {
    companion object {
        /** Mirrors `ActivityTxDetail.from(transaction:)` on iOS. */
        fun fromTransaction(tx: HomeTransaction): ActivityTxDetail {
            val kind = when (tx.kind) {
                HomeTransactionKind.Deposit -> ActivityTxKind.Deposit
                HomeTransactionKind.Withdraw -> ActivityTxKind.Withdrawal
                HomeTransactionKind.Sent -> ActivityTxKind.TransferSent
                HomeTransactionKind.OutgoingLink -> ActivityTxKind.Paylink
                HomeTransactionKind.Received, HomeTransactionKind.IncomingRequest ->
                    ActivityTxKind.TransferReceived
            }

            val isPending = tx.pending ||
                tx.kind == HomeTransactionKind.IncomingRequest ||
                tx.kind == HomeTransactionKind.OutgoingLink
            val state: ActivityTxState = if (isPending) {
                ActivityTxState.Pending(progress = 0.3, timeRemaining = "3 minutes remaining...")
            } else {
                ActivityTxState.Completed
            }

            return ActivityTxDetail(
                id = tx.id,
                kind = kind,
                counterparty = tx.counterparty,
                amount = tx.amount,
                createdOn = TimestampDisplay.fullLabel(tx.timestamp),
                transactionId = if (isPending) "Pending" else "0x8f…a3b1",
                state = state,
                steps = steps(kind, isPending),
            )
        }

        private fun steps(kind: ActivityTxKind, pending: Boolean): List<ActivityTxStep> {
            val template: List<Pair<String, String?>> = when (kind) {
                ActivityTxKind.Deposit -> listOf(
                    "L1 confirmed" to "18:30:02",
                    "Detected" to "18:31:44",
                    "Swept" to "18:45:12",
                    "Claimed" to "20:50:09",
                    "Completed" to "20:54:26",
                )
                ActivityTxKind.Withdrawal -> listOf(
                    "L2 submitted" to "18:30:02",
                    "L2 confirmed" to "18:31:10",
                    "Rollup posted" to "18:45:00",
                    "L1 confirmed" to "20:10:33",
                    "Completed" to "20:12:04",
                )
                ActivityTxKind.TransferSent, ActivityTxKind.TransferReceived,
                ActivityTxKind.Paylink, ActivityTxKind.IncomingRequest,
                -> listOf(
                    "Submitted" to "18:30:02",
                    "Mining on L2" to "18:30:18",
                    "Confirmed" to "18:30:41",
                    "Completed" to "18:30:42",
                )
            }

            if (!pending) {
                return template.map { ActivityTxStep(it.first, ActivityTxStepStatus.Done, it.second) }
            }

            return template.mapIndexed { index, item ->
                val status = when (index) {
                    0 -> ActivityTxStepStatus.Done
                    1 -> ActivityTxStepStatus.Active
                    else -> ActivityTxStepStatus.Upcoming
                }
                val showTrailing = status != ActivityTxStepStatus.Active && index >= template.size - 2
                ActivityTxStep(
                    label = item.first,
                    status = status,
                    trailing = if (showTrailing) {
                        if (status == ActivityTxStepStatus.Done) {
                            item.second
                        } else if (index == template.size - 2) {
                            "3 minutes remaining"
                        } else {
                            item.second
                        }
                    } else {
                        null
                    },
                )
            }
        }
    }
}
