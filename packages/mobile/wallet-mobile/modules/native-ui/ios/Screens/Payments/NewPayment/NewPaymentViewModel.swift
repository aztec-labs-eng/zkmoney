import SwiftUI

class NewPaymentViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var contacts: [ContactOption] = []
    @Published var showBack: Bool = true

    /// `"send"` (default) or `"receive"`. Drives the nav title and which
    /// "other ways" cards render. The contact picker (search + recents + view
    /// all + tap-to-chat) is shared across both — the Send and Receive pages
    /// are the same screen with a different frame. Set by the parent
    /// (`PaymentLandingScreen` via the `variant` prop).
    @Published var variant: String = "send"

    /// The tag the parent (`payments.tsx`) currently has resolution state for.
    /// `nil` when nothing is in flight. The view only trusts `resolveStatus`
    /// when this matches its current `trimmedQuery`.
    @Published var resolvedTag: String? = nil

    /// `"resolving"` | `"found"` | `"not_found"`. Other values are treated as
    /// "no state yet" by the view. Set by the parent in response to an
    /// `onResolveTagRequest` event.
    @Published var resolveStatus: String? = nil

    /// True while a `saveResolvedTag` write is in flight (ContactStorage
    /// + refresh). Drives the CTA's busy state on tap.
    @Published var isSavingContact: Bool = false

    /// Save-phase error (duplicate tag race, storage failure). Cleared by
    /// the parent on the next resolve or save attempt.
    @Published var saveErrorMessage: String? = nil
}
