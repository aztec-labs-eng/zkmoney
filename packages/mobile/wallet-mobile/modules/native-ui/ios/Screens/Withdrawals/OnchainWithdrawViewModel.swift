import SwiftUI

class OnchainWithdrawViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var recentWallets: [OnchainWithdrawRecentWallet] = []
    @Published var balanceDisplay: String = ""
    @Published var balanceRaw: Double = 0
    @Published var tokenSymbol: String = "USDC"
    @Published var etaText: String = "~15 minutes"

    /// Prefill applied when the screen becomes visible. Non-empty
    /// `prefillAddress` triggers `applyPrefill(...)` and skips the
    /// `.recent` picker — used for the chat-bubble Withdraw entry. Empty
    /// keeps the existing `openSendToL1` behavior (lands in `.recent`).
    @Published var prefillAddress: String = ""
    @Published var prefillAlias: String = ""
    @Published var prefillProvenance: String = "deposit-attested"
}
