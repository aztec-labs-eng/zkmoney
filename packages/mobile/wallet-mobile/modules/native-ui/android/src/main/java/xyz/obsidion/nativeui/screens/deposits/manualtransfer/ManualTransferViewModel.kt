package xyz.obsidion.nativeui.screens.deposits.manualtransfer

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** Kotlin port of ios/Screens/Deposits/ManualTransfer/ManualTransferViewModel.swift. */
class ManualTransferViewModel {
    var visible by mutableStateOf(false)
    var depositAddress by mutableStateOf("")
    var tokenSymbol by mutableStateOf("USDC")
    var networkName by mutableStateOf("Ethereum (ERC20)")
    var tokenLogoUrl by mutableStateOf<String?>(null)
    var isGenerating by mutableStateOf(false)

    /**
     * Full string the QR should encode. Built in React as an EIP-681 URI so
     * the QR and the Share button stay in sync. Falls back to the plain
     * address if the React side passes just an address.
     */
    var qrPayload by mutableStateOf("")
}
