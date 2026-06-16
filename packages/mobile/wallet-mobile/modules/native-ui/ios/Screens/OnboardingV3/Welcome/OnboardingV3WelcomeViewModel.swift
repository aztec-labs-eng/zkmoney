import SwiftUI

/// Phase of the account-creation / log-in flow, pushed from React as a string prop.
enum OnboardingV3Phase: String {
    /// Base welcome screen, "Let's go" enabled.
    case idle
    /// "Choose your account" picker sheet listing saved usertags from the
    /// synced Keychain passkey-identity map.
    case chooseAccount
    /// Passkey creation in flight (iOS system sheet is up) — show the
    /// "Claim your account" progress sheet behind it.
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
    /// Usertags saved in the Keychain passkey-identity map. Non-empty hides
    /// the tag pill on the welcome screen and enables the log-in picker.
    @Published var savedUsertags: [String] = []
    @Published var phase: OnboardingV3Phase = .idle
    @Published var errorMessage: String = ""
    /// Whether to offer the "use a hardware security key (YubiKey)" option.
    /// React sets this from `isSecurityKeyPrfSupported()` (iOS 26.4+) so the
    /// option is hidden on devices where security-key PRF is unavailable.
    @Published var securityKeySupported: Bool = false
    /// Drives the post-detect no-backup warning sheet. React sets this true when a
    /// fresh create resolves to a security key (front-core's `onSecurityKeyDetected`)
    /// BEFORE the on-chain deploy; the ack/decline events resolve the gate.
    @Published var showSecurityKeyWarning: Bool = false
}
