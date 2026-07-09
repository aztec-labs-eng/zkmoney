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
    /// Fixed protocol fee deducted from the deposit before it lands on L2.
    @Published var depositFeeUsd: Double = 0.25
    @Published var txStatus: String = "idle"
}
