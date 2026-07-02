package xyz.obsidion.nativeui.screens.activity

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ActivityTxDetail

/**
 * Compose state holder mirroring the `TxDetailViewModel` in
 * ios/Bridge/TxDetail/NativeTxDetailExpoView.swift. The decoded detail is
 * pushed from React via the `detail` JSON-string prop.
 */
class TxDetailViewModel {
    var detail by mutableStateOf<ActivityTxDetail?>(null)
}
