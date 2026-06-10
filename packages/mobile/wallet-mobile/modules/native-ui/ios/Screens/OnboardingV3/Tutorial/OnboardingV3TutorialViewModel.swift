import SwiftUI

/// Nothing is pushed from React yet — slides are static — but the screen keeps
/// a ViewModel per the native-ui 5-file convention (and so the PreviewApp and
/// the ExpoView share one instantiation pattern with every other screen).
final class OnboardingV3TutorialViewModel: ObservableObject {}
