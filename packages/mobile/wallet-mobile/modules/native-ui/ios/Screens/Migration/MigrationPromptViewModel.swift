import SwiftUI

// STAGED, UNVERIFIED (needs an Xcode/simulator build to render). ObservableObject
// backing the migration prompt; state is pushed from React. Deliberately no
// ExpoModulesCore import so PreviewApp can compile the screen.
class MigrationPromptViewModel: ObservableObject {
    @Published var visible: Bool = false
    /// Mirrors the MigrationFlowPhase union pushed from React (+ "idle"):
    /// idle | discovering | exiting | withdrawing | reclaiming | done | failed
    /// | updatingAddress | addressUpdatePending (the post-migration resolver re-point).
    @Published var phase: String = "idle"
    /// Migratable / migrated amount, display string.
    @Published var amount: String = ""
    @Published var errorMessage: String = ""

    /// Human progress label for the in-flight phases.
    var progressLabel: String {
        switch phase {
        case "discovering": return "Checking your balance…"
        case "exiting": return "Proving ownership…"
        case "withdrawing": return "Moving funds off the old network…"
        case "reclaiming": return "Re-establishing on the new network…"
        case "updatingAddress": return "Updating your address…"
        default: return ""
        }
    }

    var isInFlight: Bool {
        ["discovering", "exiting", "withdrawing", "reclaiming", "updatingAddress"].contains(phase)
    }
}
