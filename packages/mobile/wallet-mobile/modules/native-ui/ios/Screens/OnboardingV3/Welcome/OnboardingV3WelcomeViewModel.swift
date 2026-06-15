import SwiftUI

/// Phase of the account-creation / log-in flow, pushed from React as a string prop.
enum OnboardingV3Phase: String {
    /// Base welcome screen, "Get started" enabled.
    case idle
    /// "Choose your account" picker sheet listing saved usertags from the
    /// synced Keychain passkey-identity map.
    case chooseAccount
    /// Explainer bottom sheet ("Welcome @<tag>") shown after "Get started" on a
    /// fresh install, BEFORE the iOS passkey system sheet. Its "Create account"
    /// button starts the real creation flow.
    case introCreate
    /// Passkey creation in flight (iOS system sheet is up) — the intro sheet
    /// stays behind it with its button in a loading state.
    case creatingAccount
    /// Account created; tag claim / profile prep in flight — show the
    /// "You're almost in" progress sheet.
    case preparingWallet
    /// Log-in with an existing passkey in flight — show the "You're almost in"
    /// progress sheet with login labels (account found / preparing wallet).
    case loggingIn
}

final class OnboardingV3WelcomeViewModel: ObservableObject {
    @Published var usertag: String = ""
    /// Usertags saved in the Keychain passkey-identity map. Non-empty makes
    /// "Get started" open the log-in picker instead of the create-account
    /// explainer sheet.
    @Published var savedUsertags: [String] = []
    @Published var phase: OnboardingV3Phase = .idle
    @Published var errorMessage: String = ""
}
