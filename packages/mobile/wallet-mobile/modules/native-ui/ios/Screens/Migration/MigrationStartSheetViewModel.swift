import SwiftUI

/// State pushed from React for the "Upgrade to a faster zk.money" start sheet.
/// Steps: "pitch" | "explainer" | "signing" | "retry".
class MigrationStartSheetViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var step: String = "pitch"
}
