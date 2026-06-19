import SwiftUI

class WithdrawFundsViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var recipientAddress: String = ""
    @Published var recipientAlias: String = ""
    @Published var recipientProvenance: String = "saved-recipient"
    @Published var step: String = "amount"
    @Published var amount: String = ""
    @Published var balanceDisplay: String = ""
    @Published var balanceRaw: Double = 0
    @Published var tokenSymbol: String = "USDC"
    @Published var etaText: String = ""
    @Published var errorMessage: String = ""
    @Published var provingStage: String = ""
    @Published var provingElapsed: Int = 0
    @Published var l1TxHash: String = ""
    @Published var currentUserName: String = "You"
    @Published var currentUserHandle: String = "@"

    /// Seconds left in the post-Confirm 5s undo window (Figma 7585-9570). Drives
    /// the gradient "Cancel (Ns)" CTA on the `sending` step.
    @Published var cancelCountdown: Int = 0
    /// Sent-transfer detail status (Figma 7585-9703 pending / 7585-9891
    /// completed): "pending" | "completed" | "failed". Fed from the
    /// WithdrawalStorage subscription in useWithdrawIntegration.
    @Published var txStatus: String = "pending"
    /// Pending-status trailing text on the detail screen (e.g. "3 minutes...").
    /// Empty → "Pending". Best-effort client-side ETA, not authoritative.
    @Published var statusRemaining: String = ""
}
