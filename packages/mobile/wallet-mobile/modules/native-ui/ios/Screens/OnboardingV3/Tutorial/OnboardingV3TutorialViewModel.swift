import SwiftUI

/// Slide copy is static, but React pushes the freshly-claimed `usertag` so the
/// first slide can name the user's public address ("Anyone can send to
/// @<tag>.zk.money…"). Kept as a ViewModel per the native-ui 5-file convention
/// (so the PreviewApp and the ExpoView share one instantiation pattern).
final class OnboardingV3TutorialViewModel: ObservableObject {
    @Published var usertag: String = ""
}
