import SwiftUI

class ManualTransferViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var depositAddress: String = ""
    @Published var tokenSymbol: String = "BOLD"
    @Published var networkName: String = "Ethereum"
    @Published var tokenLogoUrl: String?
    @Published var isGenerating: Bool = false
    /// Full string the QR should encode. Built in React as an EIP-681 URI so
    /// the QR and the Share button stay in sync. Falls back to the plain
    /// address if the React side passes just an address.
    @Published var qrPayload: String = ""
    /// Address-lifetime caveat rendered under the address card. Empty hides
    /// the row (the legacy stealth addresses have no expiry to warn about).
    @Published var validityNote: String = ""
    /// Flat deposit fee as a decimal string (e.g. "0.25"). Empty until read.
    @Published var depositFee: String = ""
    /// True once the on-chain fee has been read; gates the fee card.
    @Published var feeReady: Bool = false
}
