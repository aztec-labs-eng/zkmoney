import SwiftUI

/// View model for the Receive-from-Ethereum amount-entry screen (Figma nodes
/// 7585-11042 / 7585-11092). The user enters how much to pull from their
/// connected external wallet into the one-time stealth address. All fields are
/// pushed from React.
///
/// Colocated with the ContentView (no `ExpoModulesCore` import) for PreviewApp.
class ReceiveEthAmountViewModel: ObservableObject {
    @Published var visible: Bool = false
    /// Connected wallet name shown as the nav title, e.g. "Rainbow".
    @Published var walletName: String = ""
    /// Connected wallet address, already truncated for display by React.
    @Published var walletAddress: String = ""
    /// Connected wallet balance string, e.g. "$200".
    @Published var balance: String = ""
    @Published var currency: String = "USDC"
    @Published var networkName: String = "Ethereum (ERC20)"
    /// "idle" | "awaiting_signature" — drives the CTA loading state.
    @Published var txStatus: String = "idle"
    /// Flat deposit fee as a decimal string (e.g. "0.25"). Empty until read.
    @Published var depositFee: String = ""
    /// True once the on-chain fee has been read; gates the net breakdown.
    @Published var feeReady: Bool = false
}
