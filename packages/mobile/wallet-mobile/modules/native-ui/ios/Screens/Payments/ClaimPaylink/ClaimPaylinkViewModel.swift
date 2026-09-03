import SwiftUI

class ClaimPaylinkViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var step: String = "input"
    @Published var parsedAmount: String = ""
    @Published var parsedType: String = ""
    /// Plaintext claim email from email-flavor links; empty for other flavors.
    @Published var parsedEmail: String = ""
    /// Creator's memo from the escrow note; empty hides the row.
    @Published var parsedMemo: String = ""
    @Published var provingStage: String = ""
    @Published var provingElapsed: Int = 0
    /// True while a native passkey/WebAuthn signing modal is up during the claim
    /// prove. The inline "Accept" button's fixed "40s" countdown freezes while
    /// this is set, so the user-paced manual signature isn't counted against the
    /// estimate (mirrors the send flow's proving sheet).
    @Published var signing: Bool = false
    @Published var errorMessage: String = ""
    @Published var hasCachedProof: Bool = false
    @Published var cachedEmail: String = ""
    /// Best-effort sender label shown in the confirm sheet's "Sent from" card.
    /// A cold deeplink can't resolve the real sender (the parse yields no
    /// sender identity), so this defaults to "Someone" TS-side; a future
    /// claim-from-contact-chat path can pass the real `@tag`.
    @Published var counterparty: String = ""
}
