import SwiftUI

/// Which welcome screen to show, pushed from React as a string prop. Selected
/// (in future) by whether the user has a usertag claimed from their X handle:
/// claimed -> `.createAccount`; not claimed -> `.waitlist`.
enum OnboardingV3WelcomeVariant: String {
    /// "You're one of the first users!" — "Get started" creates / logs in.
    case createAccount
    /// "Join the waitlist to get early access" — "Join waitlist" (external) plus
    /// an "I already have an account / Log in" link that opens the manual-tag
    /// entry sheet.
    case waitlist
}

/// Phase of the account-creation / log-in flow, pushed from React as a string prop.
enum OnboardingV3Phase: String {
    /// Base welcome screen, "Get started" enabled.
    case idle
    /// "Pick an account to continue" picker sheet listing saved usertags from
    /// the synced Keychain passkey-identity map.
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
    /// On-chain tag registration in flight (oxide Registry via account-service).
    /// A minutes-long L1 step, so the progress sheet carries duration-expectation
    /// copy telling the user to keep the app open.
    case registeringTag
    /// Log-in with an existing passkey in flight — show the "You're almost in"
    /// progress sheet with login labels (account found / preparing wallet).
    case loggingIn
    /// "Search account by typing your @tag" sheet — manual log-in entry for an
    /// account that isn't in the saved picker list.
    case typeTag
    /// "No account found" sheet — shown when the typed @tag has no passkey on
    /// this device; its "Claim your tag" button starts account creation.
    case noAccountFound
}

final class OnboardingV3WelcomeViewModel: ObservableObject {
    @Published var variant: OnboardingV3WelcomeVariant = .createAccount
    @Published var usertag: String = ""
    /// Tag of the account being logged into, when known (a picked saved account
    /// or a manually-typed tag). Shown on the "You're almost in" progress sheet
    /// during `.loggingIn`; empty for the show-all-passkeys path where the tag
    /// isn't known until after the credential is picked.
    @Published var loginUsertag: String = ""
    /// Usertags saved in the Keychain passkey-identity map. Non-empty makes
    /// "Get started" open the log-in picker instead of the create-account
    /// explainer sheet.
    @Published var savedUsertags: [String] = []
    @Published var phase: OnboardingV3Phase = .idle
    @Published var errorMessage: String = ""
    /// Drives the post-detect no-backup warning sheet. React sets this true when a
    /// fresh create resolves to a security key (front-core's `onSecurityKeyDetected`)
    /// BEFORE the on-chain deploy; the ack/decline events resolve the gate.
    @Published var showSecurityKeyWarning: Bool = false
}
