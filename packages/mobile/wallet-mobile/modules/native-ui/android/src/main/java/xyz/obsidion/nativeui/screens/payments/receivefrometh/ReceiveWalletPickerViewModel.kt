package xyz.obsidion.nativeui.screens.payments.receivefrometh

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import xyz.obsidion.nativeui.screens.onboarding.connectwallet.WalletItem

/**
 * Kotlin port of ios/Screens/Payments/ReceiveFromEth/ReceiveWalletPickerViewModel.swift.
 *
 * View model for the Receive-flow "Connect your mobile wallet" picker (Figma
 * node 7522-5521). Reuses the module's shared [WalletItem] model (defined in
 * ConnectWalletViewModel.kt, mirroring the iOS colocated model). All fields
 * are pushed from React.
 */
class ReceiveWalletPickerViewModel {
    var visible by mutableStateOf(false)
    var wallets by mutableStateOf<List<WalletItem>>(emptyList())
}
