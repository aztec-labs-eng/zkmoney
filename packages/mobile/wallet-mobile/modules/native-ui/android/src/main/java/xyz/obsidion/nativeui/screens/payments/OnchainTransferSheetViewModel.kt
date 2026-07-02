package xyz.obsidion.nativeui.screens.payments

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Compose state holder mirroring ios/Screens/Payments/OnchainTransferSheetViewModel.swift.
 * Props are pushed from React via the Expo Module Prop closures.
 */
class OnchainTransferSheetViewModel {
    var visible by mutableStateOf(false)
}
