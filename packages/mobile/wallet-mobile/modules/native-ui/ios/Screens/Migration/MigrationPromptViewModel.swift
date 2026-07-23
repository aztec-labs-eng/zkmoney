import SwiftUI

// STAGED, UNVERIFIED (needs an Xcode/simulator build to render). ObservableObject
// backing the migration prompt; state is pushed from React. Deliberately no
// ExpoModulesCore import so PreviewApp can compile the screen.
class MigrationPromptViewModel: ObservableObject {
    @Published var visible: Bool = false
    /// Mirrors the MigrationFlowPhase union pushed from React (+ "idle"):
    /// idle | discovering | exiting | withdrawing | awaitingExecution | reclaiming | done
    /// | failed | addressUpdatePrompt | updatingAddress | addressUpdatePending
    /// (the pre-exit resolver re-point: explainer → signing → retry affordance; the exit's SIPA
    /// recipients bind to the registry record, so it runs before funds move).
    ///
    /// A phase missing from `isInFlight` falls through to the START prompt — "Move your funds to
    /// the new network" shown to someone whose migration is already running. Add new phases to
    /// both lists below.
    @Published var phase: String = "idle"
    /// Migratable / migrated amount, display string.
    @Published var amount: String = ""
    /// Withdrawal operations broadcast so far — one per exit-proof batch the user signs.
    @Published var operationCount: Int = 0
    /// Total operations this exit will broadcast (0 = not yet known) — the x-of-n denominator.
    @Published var plannedOperations: Int = 0
    /// Deposits that could not be exited (shown on the done card).
    @Published var residualCount: Int = 0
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

    /// What the in-flight phase means for the user's funds: proof count, value, and who
    /// finishes the job. Empty for phases with nothing to add over the label.
    var progressDetail: String {
        let value = amount.isEmpty ? "your balance" : amount
        switch phase {
        case "exiting":
            return "Generating exit proofs for \(value). Each becomes a withdrawal you sign on the new network — a relayer completes it for you."
        case "withdrawing":
            if plannedOperations > 0 {
                return "Withdrawal \(min(operationCount + 1, plannedOperations)) of \(plannedOperations) for \(value) — you sign each one; relayers complete them on your behalf."
            }
            return "Signing withdrawals for \(value) — a relayer completes each one for you."
        case "awaitingExecution":
            let published = plannedOperations > 0 ? "All \(plannedOperations) withdrawals" : "Your withdrawals"
            return "\(published) for \(value) are published — relayers are completing them."
        default:
            return ""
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
