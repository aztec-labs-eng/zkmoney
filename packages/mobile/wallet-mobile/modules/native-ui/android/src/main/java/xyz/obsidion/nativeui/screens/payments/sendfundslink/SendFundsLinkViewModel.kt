package xyz.obsidion.nativeui.screens.payments.sendfundslink

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Compose state holder mirroring
 * ios/Screens/Payments/SendFundsLink/SendFundsLinkViewModel.swift. Props are
 * pushed from React via the Expo Module Prop closures.
 */
class SendFundsLinkViewModel {
    var visible by mutableStateOf(false)
    var step by mutableStateOf("amount")
    var amount by mutableStateOf("")
    var provingStage by mutableStateOf("")
    var provingElapsed by mutableStateOf(0)

    /**
     * True while a native signing modal is up. The proving sheet's
     * "Cancel (Ns)" countdown freezes while this is set.
     */
    var signing by mutableStateOf(false)
    var paylinkUrl by mutableStateOf("")
    var createdTimestamp by mutableStateOf("")
    var errorMessage by mutableStateOf("")

    /** Sender identity for the From card on the `amount` step. */
    var senderName by mutableStateOf("")
    var senderHandle by mutableStateOf("")
    var balance by mutableStateOf(0.0)

    /**
     * Dev-only: offer the short-window test expiry option in the picker.
     * Set from `__DEV__` at the RN layer; false in release.
     */
    var showTestExpiryOption by mutableStateOf(false)

    /**
     * The user's own pay-to identity, e.g. "honktheg00se.zk.money" — shown in
     * the "Your address" row of the create form.
     */
    var userAddress by mutableStateOf("")

    /**
     * Paylink-success detail bundle delivered from TS for the `success` step.
     * Set **before** transitioning to `step = "success"`.
     */
    var successDetail by mutableStateOf<PaylinkSuccessDetail?>(null)
}
