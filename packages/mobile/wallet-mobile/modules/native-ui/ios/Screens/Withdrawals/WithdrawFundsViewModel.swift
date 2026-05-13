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
}
