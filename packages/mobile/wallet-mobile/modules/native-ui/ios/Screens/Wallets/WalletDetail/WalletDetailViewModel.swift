import SwiftUI

class WalletDetailViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var walletName: String = ""
    @Published var walletAddress: String = ""
    @Published var walletImageUrl: String?
    @Published var recipientName: String = "You"
    @Published var recipientHandle: String = ""
    @Published var balance: String = ""
    @Published var balanceLoading: Bool = false
    @Published var currency: String = "USDC"
    @Published var txStatus: String = "idle"
    /// Flat deposit fee as a decimal string (e.g. "0.25"). Empty until read.
    @Published var depositFee: String = ""
    /// True once the on-chain fee has been read; gates the net breakdown.
    @Published var feeReady: Bool = false
}
