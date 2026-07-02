package xyz.obsidion.nativeui.screens.payments.receivefrometh

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Kotlin port of ios/Screens/Payments/ReceiveFromEth/ReceiveDetailViewModel.swift.
 *
 * View model for the Receive-from-Ethereum received-transfer detail (Figma
 * nodes 7585-11350 / 7585-11455). Driven by the deposit lifecycle
 * (`DepositRecord.phase`) on the React side.
 */
class ReceiveDetailViewModel {
    var visible by mutableStateOf(false)

    /** "pending" | "completed" — in-progress (gold spinner) vs Completed (green). */
    var status by mutableStateOf("pending")

    /** Formatted amount, e.g. "$100". */
    var amount by mutableStateOf("")

    /** Connected wallet address funds came from (display-truncated). */
    var fromAddress by mutableStateOf("")

    /** Formatted record date, e.g. "Today, 14:32". */
    var dateText by mutableStateOf("")
    var estimatedTime by mutableStateOf("~15 minutes")

    /** In-progress remaining-time text, e.g. "3 minutes...". */
    var statusRemaining by mutableStateOf("")
    var currency by mutableStateOf("USDC")
    var networkName by mutableStateOf("Ethereum (ERC20)")
}
