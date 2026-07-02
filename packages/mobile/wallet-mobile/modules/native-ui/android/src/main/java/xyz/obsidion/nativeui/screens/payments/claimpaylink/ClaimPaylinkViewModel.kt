package xyz.obsidion.nativeui.screens.payments.claimpaylink

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Compose state holder mirroring
 * ios/Screens/Payments/ClaimPaylink/ClaimPaylinkViewModel.swift. Props are
 * pushed from React via the Expo Module Prop closures.
 */
class ClaimPaylinkViewModel {
    var visible by mutableStateOf(false)
    var step by mutableStateOf("input")
    var parsedAmount by mutableStateOf("")
    var parsedType by mutableStateOf("")
    var provingStage by mutableStateOf("")
    var provingElapsed by mutableStateOf(0)

    /**
     * True while a native passkey/WebAuthn signing modal is up during the
     * claim prove. The proving sheet's fixed "40s" countdown freezes while
     * this is set, so the user-paced manual signature isn't counted against
     * the estimate (mirrors the send flow's proving sheet).
     */
    var signing by mutableStateOf(false)
    var errorMessage by mutableStateOf("")
    var hasCachedProof by mutableStateOf(false)
    var cachedEmail by mutableStateOf("")

    /**
     * Best-effort sender label shown in the confirm sheet's "Sent from" card.
     * A cold deeplink can't resolve the real sender, so this defaults to
     * "Someone" TS-side; a future claim-from-contact-chat path can pass the
     * real `@tag`.
     */
    var counterparty by mutableStateOf("")
}
