package xyz.obsidion.nativeui.screens.onboarding.connectwallet

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Kotlin port of
 * ios/Screens/Onboarding/ConnectWallet/ConnectWalletViewModel.swift
 * (which colocates the [WalletItem] model — mirrored here 1:1).
 */
data class WalletItem(
    val id: String,
    val name: String,
    val imageUrl: String?,
    val isConnected: Boolean,
    val isRecent: Boolean,
    /**
     * Optional bundled asset logo name. When set, the row renders this asset
     * instead of fetching `imageUrl` (used for wallets whose remote logo is
     * missing/placeholder and for the synthetic WalletConnect row).
     */
    val logoName: String? = null,
)

class ConnectWalletViewModel {
    var visible by mutableStateOf(false)
    var wallets by mutableStateOf<List<WalletItem>>(emptyList())
    var connectionStatus by mutableStateOf("disconnected")
    var connectedWalletId by mutableStateOf<String?>(null)
}
