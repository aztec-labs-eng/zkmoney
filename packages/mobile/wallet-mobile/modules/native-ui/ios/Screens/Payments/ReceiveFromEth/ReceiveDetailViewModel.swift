import SwiftUI

/// View model for the Receive-from-Ethereum received-transfer detail (Figma
/// nodes 7585-11350 / 7585-11455). Driven by the deposit lifecycle
/// (`DepositRecord.phase`) on the React side. Colocated with the ContentView
/// (no `ExpoModulesCore` import) for PreviewApp.
class ReceiveDetailViewModel: ObservableObject {
    @Published var visible: Bool = false
    /// "pending" | "completed" — maps to in-progress (gold spinner) vs Completed (green).
    @Published var status: String = "pending"
    /// Formatted amount, e.g. "$100".
    @Published var amount: String = ""
    /// Connected wallet address funds came from (display-truncated).
    @Published var fromAddress: String = ""
    /// Formatted record date, e.g. "Today, 14:32".
    @Published var dateText: String = ""
    /// Formatted deposit fee, e.g. "$0.25"; "Free" when the fee is unknown.
    @Published var feeText: String = "Free"
    @Published var estimatedTime: String = "~15 minutes"
    /// In-progress remaining-time text, e.g. "3 minutes...".
    @Published var statusRemaining: String = ""
    @Published var currency: String = "USDC"
    @Published var networkName: String = "Ethereum (ERC20)"
}
