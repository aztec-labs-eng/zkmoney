package xyz.obsidion.nativeui.screens.withdrawals

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Kotlin port of ios/Screens/Withdrawals/OnchainWithdrawViewModel.swift.
 * State pushed from React via the NativeOnchainWithdraw bridge props.
 */
class OnchainWithdrawViewModel {
    var visible by mutableStateOf(false)
    var recentWallets by mutableStateOf<List<OnchainWithdrawRecentWallet>>(emptyList())
    var balanceDisplay by mutableStateOf("")
    var balanceRaw by mutableDoubleStateOf(0.0)
    var tokenSymbol by mutableStateOf("USDC")
    var etaText by mutableStateOf("~15 minutes")

    /**
     * Landing mode when the screen becomes visible: "recent" (the picker,
     * frame 02 — the default for the "To an Ethereum address" entry) or "form"
     * (the address form, frames 03/04 — used by the chat-bubble Withdraw entry
     * with [prefillAddress] set, and the connect-mobile-wallet entry with
     * [prefillAlias] set + address empty).
     */
    var startMode by mutableStateOf("recent")

    /**
     * Prefill applied when the screen lands in `.form` (`startMode == "form"`).
     * Chat-bubble entry sets [prefillAddress] + [prefillAlias]; the
     * connect-mobile-wallet entry sets [prefillAlias] (the wallet name) with an
     * empty [prefillAddress] for the user to paste.
     */
    var prefillAddress by mutableStateOf("")
    var prefillAlias by mutableStateOf("")
    var prefillProvenance by mutableStateOf("deposit-attested")
}
