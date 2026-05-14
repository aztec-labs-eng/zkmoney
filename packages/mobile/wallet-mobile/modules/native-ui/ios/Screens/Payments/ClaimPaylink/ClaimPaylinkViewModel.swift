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
}
