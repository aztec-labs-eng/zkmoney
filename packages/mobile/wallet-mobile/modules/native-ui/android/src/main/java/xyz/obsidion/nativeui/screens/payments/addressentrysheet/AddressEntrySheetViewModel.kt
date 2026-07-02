package xyz.obsidion.nativeui.screens.payments.addressentrysheet

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Kotlin port of ios/Screens/Payments/AddressEntrySheet/AddressEntrySheetViewModel.swift.
 * State pushed from React via the NativeAddressEntrySheet bridge props.
 */
class AddressEntrySheetViewModel {
    var visible by mutableStateOf(false)
    var title by mutableStateOf("Withdraw to L1")
    var subtitle by mutableStateOf("")
    var address by mutableStateOf("")
    var alias by mutableStateOf("")
}
