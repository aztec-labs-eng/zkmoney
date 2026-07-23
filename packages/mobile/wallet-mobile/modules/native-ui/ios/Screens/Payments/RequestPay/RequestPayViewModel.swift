import SwiftUI

final class RequestPayViewModel: ObservableObject {
    @Published var visible = false
    /// review | sending | success | declined | error
    @Published var step = "review"
    @Published var requesterTag = ""
    @Published var amountLabel = ""
    @Published var dateLabel = ""
    @Published var note = ""
    @Published var expiryLabel = ""
    @Published var errorMessage = ""
    /// Pauses the proving-sheet countdown while the passkey modal is up.
    @Published var signing = false
}
