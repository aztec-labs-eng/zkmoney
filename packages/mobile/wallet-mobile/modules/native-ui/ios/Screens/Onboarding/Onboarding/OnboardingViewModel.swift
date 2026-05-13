import SwiftUI

class OnboardingViewModel: ObservableObject {
    @Published var step: String = "splash"
    @Published var isCreating: Bool = false
    @Published var creationStatus: String = ""
    @Published var creationError: String = ""
    @Published var tagInput: String = ""
    @Published var tagError: String = ""
    @Published var isRegistering: Bool = false
}
