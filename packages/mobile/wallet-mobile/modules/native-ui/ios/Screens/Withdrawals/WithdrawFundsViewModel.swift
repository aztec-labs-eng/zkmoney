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

    /// Freezes the gradient "Cancel (Ns)" countdown on the `sending` step while
    /// a native passkey/WebAuthn modal is up — the manual signature is
    /// user-paced and shouldn't count against the fixed proving estimate.
    /// Mirrors the paylink proving sheet's `paused`. Fed from
    /// `useWithdrawFlow`'s proving-progress signing-start/end listeners.
    @Published var signing: Bool = false
    /// Sent-transfer detail status (Figma 7585-9703 pending / 7585-9891
    /// completed): "pending" | "completed" | "failed". Fed from the
    /// WithdrawalStorage subscription in useWithdrawIntegration.
    @Published var txStatus: String = "pending"
    /// Pending-status trailing text on the detail screen (e.g. "3 minutes...").
    /// Empty → "Pending". Best-effort client-side ETA, not authoritative.
    @Published var statusRemaining: String = ""
}
