import SwiftUI

class ManualTransferViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var depositAddress: String = ""
    @Published var tokenSymbol: String = "USDC"
    @Published var networkName: String = "Ethereum (ERC20)"
    @Published var tokenLogoUrl: String?
    /// Fixed protocol fee deducted from the deposit before it lands on L2.
    @Published var depositFeeUsd: Double = 0.25
    @Published var isGenerating: Bool = false
    /// Full string the QR should encode. Built in React as an EIP-681 URI so
    /// the QR and the Share button stay in sync. Falls back to the plain
    /// address if the React side passes just an address.
    @Published var qrPayload: String = ""
    /// Address-lifetime caveat rendered under the address card. Empty hides
    /// the row (the legacy stealth addresses have no expiry to warn about).
    @Published var validityNote: String = ""
}
