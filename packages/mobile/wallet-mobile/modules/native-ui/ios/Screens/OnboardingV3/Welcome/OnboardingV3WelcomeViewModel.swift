import SwiftUI

/// Phase of the account-creation flow, pushed from React as a string prop.
enum OnboardingV3Phase: String {
    /// Base welcome screen, "Let's go" enabled.
    case idle
    /// Passkey creation in flight (iOS system sheet is up) — show the
    /// "Claim your account" progress sheet behind it.
    case creatingAccount
    /// Account created; tag claim / profile prep in flight — show the
    /// "You're almost in" progress sheet.
    case preparingWallet
}

final class OnboardingV3WelcomeViewModel: ObservableObject {
    @Published var usertag: String = ""
    @Published var phase: OnboardingV3Phase = .idle
    @Published var errorMessage: String = ""
}
