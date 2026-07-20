import SwiftUI

// STAGED, UNVERIFIED (needs an Xcode/simulator build to render). ObservableObject
// backing the migration prompt; state is pushed from React. Deliberately no
// ExpoModulesCore import so PreviewApp can compile the screen.
class MigrationPromptViewModel: ObservableObject {
    @Published var visible: Bool = false
    /// Mirrors the MigrationFlowPhase union pushed from React (+ "idle"):
    /// idle | discovering | exiting | withdrawing | awaitingExecution | reclaiming | done
    /// | failed | updatingAddress | addressUpdatePending (the post-migration resolver re-point).
    ///
    /// A phase missing from `isInFlight` falls through to the START prompt — "Move your funds to
    /// the new network" shown to someone whose migration is already running. Add new phases to
    /// both lists below.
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
        case "awaitingExecution": return "Waiting for your transfer to be completed…"
        case "reclaiming": return "Re-establishing on the new network…"
        case "updatingAddress": return "Updating your address…"
        default: return ""
        }
    }

    /// Only `awaitingExecution` waits on a third party, so it is the only phase whose duration
    /// the app cannot predict. Reassurance about timing is scoped to the phases we do control.
    var isWaitingOnThirdParty: Bool { phase == "awaitingExecution" }

    var isInFlight: Bool {
        [
            "discovering", "exiting", "withdrawing", "awaitingExecution", "reclaiming",
            "updatingAddress",
        ].contains(phase)
    }
}
