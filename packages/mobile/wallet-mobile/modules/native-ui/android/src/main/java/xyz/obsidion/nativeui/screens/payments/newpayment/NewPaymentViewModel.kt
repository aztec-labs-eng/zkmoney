package xyz.obsidion.nativeui.screens.payments.newpayment

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import xyz.obsidion.nativeui.models.ContactOption

/**
 * Compose state holder mirroring ios/Screens/Payments/NewPayment/NewPaymentViewModel.swift.
 * Props are pushed from React via the Expo Module Prop closures.
 */
class NewPaymentViewModel {
    var visible by mutableStateOf(false)
    var contacts by mutableStateOf<List<ContactOption>>(emptyList())
    var showBack by mutableStateOf(true)

    /**
     * `"send"` (default) or `"receive"`. Drives the nav title and which
     * "other ways" cards render. The contact picker (search + recents + view
     * all + tap-to-chat) is shared across both — the Send and Receive pages
     * are the same screen with a different frame. Set by the parent
     * (`PaymentLandingScreen` via the `variant` prop).
     */
    var variant by mutableStateOf("send")

    /**
     * The tag the parent (`payments.tsx`) currently has resolution state for.
     * `null` when nothing is in flight. The view only trusts `resolveStatus`
     * when this matches its current `trimmedQuery`.
     */
    var resolvedTag by mutableStateOf<String?>(null)

    /**
     * `"resolving"` | `"found"` | `"not_found"`. Other values are treated as
     * "no state yet" by the view. Set by the parent in response to an
     * `onResolveTagRequest` event.
     */
    var resolveStatus by mutableStateOf<String?>(null)

    /**
     * True while a `saveResolvedTag` write is in flight (ContactStorage
     * + refresh). Drives the CTA's busy state on tap.
     */
    var isSavingContact by mutableStateOf(false)

    /**
     * Save-phase error (duplicate tag race, storage failure). Cleared by
     * the parent on the next resolve or save attempt.
     */
    var saveErrorMessage by mutableStateOf<String?>(null)
}
