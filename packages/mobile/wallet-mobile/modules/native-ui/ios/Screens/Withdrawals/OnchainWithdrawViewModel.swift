import SwiftUI

class OnchainWithdrawViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var recentWallets: [OnchainWithdrawRecentWallet] = []
    @Published var balanceDisplay: String = ""
    @Published var balanceRaw: Double = 0
    @Published var tokenSymbol: String = "BOLD"
    @Published var etaText: String = "~15 minutes"

    /// Landing mode when the screen becomes visible: "recent" (the picker,
    /// frame 02 — the default for the "To an Ethereum address" entry) or "form"
    /// (the address form, frames 03/04 — used by the chat-bubble Withdraw entry
    /// with `prefillAddress` set, and the connect-mobile-wallet entry with
    /// `prefillAlias` set + address empty).
    @Published var startMode: String = "recent"

    /// Prefill applied when the screen lands in `.form` (`startMode == "form"`).
    /// Chat-bubble entry sets `prefillAddress` + `prefillAlias`; the
    /// connect-mobile-wallet entry sets `prefillAlias` (the wallet name) with an
    /// empty `prefillAddress` for the user to paste.
    @Published var prefillAddress: String = ""
    @Published var prefillAlias: String = ""
    @Published var prefillProvenance: String = "deposit-attested"
}
