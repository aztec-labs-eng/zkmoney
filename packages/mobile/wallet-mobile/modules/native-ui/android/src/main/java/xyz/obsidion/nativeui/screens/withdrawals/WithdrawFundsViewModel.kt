package xyz.obsidion.nativeui.screens.withdrawals

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Kotlin port of ios/Screens/Withdrawals/WithdrawFundsViewModel.swift.
 * State pushed from React via the NativeWithdrawFunds bridge props.
 */
class WithdrawFundsViewModel {
    var visible by mutableStateOf(false)
    var recipientAddress by mutableStateOf("")
    var recipientAlias by mutableStateOf("")
    var recipientProvenance by mutableStateOf("saved-recipient")
    var step by mutableStateOf("amount")
    var amount by mutableStateOf("")
    var balanceDisplay by mutableStateOf("")
    var balanceRaw by mutableDoubleStateOf(0.0)
    var tokenSymbol by mutableStateOf("USDC")
    var etaText by mutableStateOf("")
    var errorMessage by mutableStateOf("")
    var provingStage by mutableStateOf("")
    var provingElapsed by mutableIntStateOf(0)
    var l1TxHash by mutableStateOf("")
    var currentUserName by mutableStateOf("You")
    var currentUserHandle by mutableStateOf("@")

    /**
     * Freezes the local 40s "Cancel (Ns)" countdown on the `sending` step while
     * a native passkey/WebAuthn modal is up — the manual signature is
     * user-paced and shouldn't count against the fixed proving estimate.
     * Mirrors the paylink proving sheet's `paused`. Fed from
     * `useWithdrawFlow`'s proving-progress signing-start/end listeners.
     */
    var signing by mutableStateOf(false)

    /**
     * Sent-transfer detail status (Figma 7585-9703 pending / 7585-9891
     * completed): "pending" | "completed" | "failed". Fed from the
     * WithdrawalStorage subscription in useWithdrawIntegration.
     */
    var txStatus by mutableStateOf("pending")

    /**
     * Pending-status trailing text on the detail screen (e.g. "3 minutes...").
     * Empty → "Pending". Best-effort client-side ETA, not authoritative.
     */
    var statusRemaining by mutableStateOf("")
}
