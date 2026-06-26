import SwiftUI

class SendFundsLinkViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var step: String = "amount"
    @Published var amount: String = ""
    @Published var provingStage: String = ""
    @Published var provingElapsed: Int = 0
    @Published var paylinkUrl: String = ""
    @Published var createdTimestamp: String = ""
    @Published var errorMessage: String = ""

    /// Sender identity for the From card on the `amount` step.
    @Published var senderName: String = ""
    @Published var senderHandle: String = ""
    @Published var balance: Double = 0

    /// Dev-only: offer the short-window test expiry option in the picker.
    /// Set from `__DEV__` at the RN layer; false in release.
    @Published var showTestExpiryOption: Bool = false

    /// Internal state — the draft built by `PaymentLinkAmountView` and
    /// consumed by the `confirm` step. Not exposed via the bridge; lives
    /// purely in Swift between the amount and confirm transitions.
    @Published var pendingDraft: PaymentLinkDraft? = nil

    /// Paylink-success detail bundle delivered from TS for the `success` step.
    /// Set **before** transitioning to `step = "success"`.
    @Published var successDetail: PaylinkSuccessDetail? = nil
}
