package xyz.obsidion.nativeui.screens.onboarding.boot

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Compose state holder mirroring ios/Screens/Boot/BootLoadingViewModel.swift.
 * Props are pushed from React via the Expo Module Prop closures.
 */
class BootLoadingViewModel {
    var errorMessage by mutableStateOf("")

    /**
     * Human-readable current stage (e.g. "Initializing wallet…",
     * "Loading account…"). Empty hides the stage label.
     */
    var loadingStage by mutableStateOf("")

    /**
     * When flipped true, the view scales the radial background up and fades
     * the whole screen to zero opacity, then fires `onDismissComplete` so JS
     * can unmount the view. One-shot trigger — flipping back to false
     * mid-animation is unsupported.
     */
    var isDismissing by mutableStateOf(false)

    /**
     * Non-empty when the most recent biometric / unlock attempt failed.
     * Renders a "Try again" block in place of the progress bar — tapping the
     * button fires `onRetryUnlock` so JS can re-invoke `getSecretKey` and
     * surface a fresh biometric prompt without restarting the app.
     */
    var unlockErrorMessage by mutableStateOf("")
}
