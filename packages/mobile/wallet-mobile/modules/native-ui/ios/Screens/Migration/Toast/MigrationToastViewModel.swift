import SwiftUI

// ObservableObject backing the migration toast; state is pushed from React.
// Deliberately no ExpoModulesCore import so PreviewApp can compile it.
class MigrationToastViewModel: ObservableObject {
    @Published var visible: Bool = false
    /// "working" | "signing" | "confirm" | "finishing"; unknown strings get the working treatment.
    @Published var state: String = "working"
    /// Label override; empty uses the per-state default.
    @Published var label: String = ""
    /// Optional footnote under the label.
    @Published var detail: String = ""

    var defaultLabel: String {
        switch state {
        case "signing": return "Confirm in Passwords…"
        case "confirm": return "Confirm it's you, to finish"
        case "finishing": return "Finishing up — safe to leave"
        default: return "Upgrading your account…"
        }
    }

    var resolvedLabel: String { label.isEmpty ? defaultLabel : label }
}
