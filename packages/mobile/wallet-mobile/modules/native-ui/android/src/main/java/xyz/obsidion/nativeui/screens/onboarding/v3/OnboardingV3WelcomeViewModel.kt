package xyz.obsidion.nativeui.screens.onboarding.v3

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Kotlin port of
 * ios/Screens/OnboardingV3/Welcome/OnboardingV3WelcomeViewModel.swift.
 * Props are pushed from React via the Expo Module Prop closures; raw string
 * values map through [OnboardingV3WelcomeVariant.fromRaw] /
 * [OnboardingV3Phase.fromRaw] exactly like the Swift `rawValue` initializers.
 */

/** Which welcome screen to show, pushed from React as a string prop. */
enum class OnboardingV3WelcomeVariant(val raw: String) {
    /** "You're one of the first users!" — "Get started" creates / logs in. */
    CreateAccount("createAccount"),

    /**
     * "Join the waitlist to get early access" — "Join waitlist" (external)
     * plus an "I already have an account / Log in" link that opens the
     * manual-tag entry sheet.
     */
    Waitlist("waitlist");

    companion object {
        fun fromRaw(raw: String?): OnboardingV3WelcomeVariant =
            entries.firstOrNull { it.raw == raw } ?: CreateAccount
    }
}

/** Phase of the account-creation / log-in flow, pushed from React as a string prop. */
enum class OnboardingV3Phase(val raw: String) {
    /** Base welcome screen, "Get started" enabled. */
    Idle("idle"),

    /** "Pick an account to continue" picker sheet listing saved usertags. */
    ChooseAccount("chooseAccount"),

    /**
     * Explainer bottom sheet ("Welcome @<tag>") shown after "Get started" on
     * a fresh install, BEFORE the platform passkey system sheet.
     */
    IntroCreate("introCreate"),

    /**
     * Passkey creation in flight (system sheet is up) — the intro sheet stays
     * behind it with its button in a loading state.
     */
    CreatingAccount("creatingAccount"),

    /**
     * Account created; tag claim / profile prep in flight — show the "You're
     * almost in" progress sheet.
     */
    PreparingWallet("preparingWallet"),

    /**
     * Log-in with an existing passkey in flight — show the "You're almost in"
     * progress sheet with login labels (account found / preparing wallet).
     */
    LoggingIn("loggingIn"),

    /** "Search account by typing your @tag" sheet — manual log-in entry. */
    TypeTag("typeTag"),

    /**
     * "No account found" sheet — shown when the typed @tag has no passkey on
     * this device; its "Claim your tag" button starts account creation.
     */
    NoAccountFound("noAccountFound");

    companion object {
        fun fromRaw(raw: String?): OnboardingV3Phase =
            entries.firstOrNull { it.raw == raw } ?: Idle
    }
}

class OnboardingV3WelcomeViewModel {
    var variant by mutableStateOf(OnboardingV3WelcomeVariant.CreateAccount)
    var usertag by mutableStateOf("")

    /**
     * Tag of the account being logged into, when known (a picked saved account
     * or a manually-typed tag). Shown on the "You're almost in" progress sheet
     * during [OnboardingV3Phase.LoggingIn]; empty for the show-all-passkeys
     * path where the tag isn't known until after the credential is picked.
     */
    var loginUsertag by mutableStateOf("")

    /**
     * Usertags saved in the synced passkey-identity map. Non-empty makes
     * "Get started" open the log-in picker instead of the create-account
     * explainer sheet.
     */
    var savedUsertags by mutableStateOf<List<String>>(emptyList())

    var phase by mutableStateOf(OnboardingV3Phase.Idle)
    var errorMessage by mutableStateOf("")

    /**
     * Drives the post-detect no-backup warning sheet. React sets this true
     * when a fresh create resolves to a security key (front-core's
     * `onSecurityKeyDetected`) BEFORE the on-chain deploy; the ack/decline
     * events resolve the gate.
     */
    var showSecurityKeyWarning by mutableStateOf(false)
}
