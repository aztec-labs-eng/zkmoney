import SwiftUI

class SendFundsLinkViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var step: String = "amount"
    @Published var amount: String = ""
    @Published var provingStage: String = ""
    @Published var provingElapsed: Int = 0
    /// True while a native passkey/WebAuthn signing modal is up. The proving
    /// sheet's "Cancel (Ns)" countdown freezes while this is set.
    @Published var signing: Bool = false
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

    /// The user's own pay-to identity, e.g. "honktheg00se.zk.money" — shown in
    /// the "Your address" row of the create form.
    @Published var userAddress: String = ""

    /// Paylink-success detail bundle delivered from TS for the `success` step.
    /// Set **before** transitioning to `step = "success"`.
    @Published var successDetail: PaylinkSuccessDetail? = nil

    /// Speculative-create draft the confirm sheet renders from. Populated
    /// natively when "Create link" is tapped, BEFORE React pushes
    /// `step = "confirm"`; the confirm gate reads it via `confirmView`.
    @Published var pendingDraft: PaymentLinkDraft? = nil
}
