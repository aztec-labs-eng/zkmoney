package xyz.obsidion.nativeui.screens.payments.receivefrometh

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Kotlin port of ios/Screens/Payments/ReceiveFromEth/ReceiveEthAmountViewModel.swift.
 *
 * View model for the Receive-from-Ethereum amount-entry screen (Figma nodes
 * 7585-11042 / 7585-11092). The user enters how much to pull from their
 * connected external wallet into the one-time stealth address. All fields
 * are pushed from React.
 */
class ReceiveEthAmountViewModel {
    var visible by mutableStateOf(false)

    /** Connected wallet name shown as the nav title, e.g. "Rainbow". */
    var walletName by mutableStateOf("")

    /** Connected wallet address, already truncated for display by React. */
    var walletAddress by mutableStateOf("")

    /** Connected wallet balance string, e.g. "$200". */
    var balance by mutableStateOf("")
    var currency by mutableStateOf("USDC")
    var networkName by mutableStateOf("Ethereum (ERC20)")

    /** "idle" | "awaiting_signature" — drives the CTA loading state. */
    var txStatus by mutableStateOf("idle")
}
