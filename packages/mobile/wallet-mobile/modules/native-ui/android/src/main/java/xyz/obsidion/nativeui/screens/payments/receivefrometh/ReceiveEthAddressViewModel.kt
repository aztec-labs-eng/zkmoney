package xyz.obsidion.nativeui.screens.payments.receivefrometh

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Kotlin port of ios/Screens/Payments/ReceiveFromEth/ReceiveEthAddressViewModel.swift.
 *
 * View model for the "Receive from an Ethereum address" screen (Figma node
 * 7406:7052). All fields are pushed from React; the view is a dumb renderer.
 */
class ReceiveEthAddressViewModel {
    var visible by mutableStateOf(false)

    /** Full 0x CREATE2 stealth deposit address. Empty while generating. */
    var depositAddress by mutableStateOf("")
    var tokenSymbol by mutableStateOf("USDC")
    var networkName by mutableStateOf("Ethereum (ERC20)")
    var isGenerating by mutableStateOf(false)
}
