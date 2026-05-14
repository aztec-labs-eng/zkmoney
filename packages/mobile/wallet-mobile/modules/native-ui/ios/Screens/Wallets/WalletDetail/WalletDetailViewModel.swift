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
}
