import SwiftUI

class BootLoadingViewModel: ObservableObject {
    @Published var errorMessage: String = ""
    /// Human-readable current stage (e.g. "Initializing wallet…",
    /// "Loading account…"). Empty hides the stage label.
    @Published var loadingStage: String = ""
    /// When flipped true, the SwiftUI view scales the radial background up
    /// and fades the whole screen to zero opacity, then fires
    /// `onDismissComplete` so JS can unmount the view. One-shot trigger —
    /// flipping back to false mid-animation is unsupported.
    @Published var isDismissing: Bool = false
    /// Non-empty when the most recent Face ID / unlock attempt failed.
    /// Renders a "Try again" block in place of the progress bar — tapping
    /// the button fires `onRetryUnlock` so JS can re-invoke `getSecretKey`
    /// and surface a fresh biometric prompt without restarting the app.
    @Published var unlockErrorMessage: String = ""
}
