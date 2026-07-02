package xyz.obsidion.nativeui.screens.wallets.walletdetail

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** Kotlin port of ios/Screens/Wallets/WalletDetail/WalletDetailViewModel.swift. */
class WalletDetailViewModel {
    var visible by mutableStateOf(false)
    var walletName by mutableStateOf("")
    var walletAddress by mutableStateOf("")
    var walletImageUrl by mutableStateOf<String?>(null)
    var recipientName by mutableStateOf("You")
    var recipientHandle by mutableStateOf("")
    var balance by mutableStateOf("")
    var balanceLoading by mutableStateOf(false)
    var currency by mutableStateOf("USDC")
    var txStatus by mutableStateOf("idle")
}
