import SwiftUI

class ClaimPaylinkViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var step: String = "input"
    @Published var parsedAmount: String = ""
    @Published var parsedType: String = ""
    @Published var provingStage: String = ""
    @Published var provingElapsed: Int = 0
    @Published var errorMessage: String = ""
    @Published var hasCachedProof: Bool = false
    @Published var cachedEmail: String = ""
    /// Best-effort sender label shown in the confirm sheet's "Sent from" card.
    /// A cold deeplink can't resolve the real sender (the parse yields no
    /// sender identity), so this defaults to "Someone" TS-side; a future
    /// claim-from-contact-chat path can pass the real `@tag`.
    @Published var counterparty: String = ""
}
