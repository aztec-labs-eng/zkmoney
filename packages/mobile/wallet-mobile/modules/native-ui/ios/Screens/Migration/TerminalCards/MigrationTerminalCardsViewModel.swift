import SwiftUI

// STAGED, UNVERIFIED (needs an Xcode/simulator build to render). ObservableObject
// backing the terminal migration cards; state is pushed from React. Deliberately no
// ExpoModulesCore import so PreviewApp can compile the screen.
class MigrationTerminalCardsViewModel: ObservableObject {
    @Published var visible: Bool = false
    /// Mirrors the MigrationFlowPhase union pushed from React (+ "idle"). Only "done"
    /// and "failed" render a card; every other phase renders nothing — those states
    /// are owned by the banner/sheet/toast surfaces.
    @Published var phase: String = "idle"
    /// Migrated amount, display string.
    @Published var amount: String = ""
    /// Deposits that could not be exited (shown on the done card).
    @Published var residualCount: Int = 0
    @Published var errorMessage: String = ""
}
