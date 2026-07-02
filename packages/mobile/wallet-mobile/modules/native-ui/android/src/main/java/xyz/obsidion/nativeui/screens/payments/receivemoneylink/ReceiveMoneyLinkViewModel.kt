package xyz.obsidion.nativeui.screens.payments.receivemoneylink

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Kotlin port of
 * ios/Screens/Payments/ReceiveMoneyLink/ReceiveMoneyLinkViewModel.swift.
 *
 * View model for the "Receive money via link" screen (Figma nodes 7406:7050
 * form / 7406:7051 result). All fields are pushed from React; the view is a
 * dumb renderer. The form-input state (amount / note / expiry) lives in the
 * ContentView, not here — only the generated-link result data crosses the
 * bridge.
 */
class ReceiveMoneyLinkViewModel {
    var visible by mutableStateOf(false)

    /** "form" (collect amount/note/expiry) | "result" (QR + share/copy). */
    var step by mutableStateOf("form")

    /** The user's own pay-to identity, e.g. "honktheg00se.zk.money". */
    var userAddress by mutableStateOf("")

    /** Full generated link the QR encodes (set by React after "Create link"). */
    var linkUrl by mutableStateOf("")

    /** Truncated link for display, e.g. "honktheg00se.zk.money/(...)". */
    var linkDisplay by mutableStateOf("")

    /** Result details rows (formatted by React). */
    var amountLabel by mutableStateOf("")
    var note by mutableStateOf("")
    var expiryLabel by mutableStateOf("")
}
