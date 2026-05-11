import SwiftUI

/// Successfully-created paylink details delivered from TS via the bridge.
/// Populated when proving completes; consumed by `PaymentLinkSuccessStep`.
struct PaylinkSuccessDetail: Equatable {
    let claimURL: String        // e.g. "claim.zk.money/TqJhPA29zWKU5"
    let claimURLSuffix: String  // optional "(...)"; empty if not used
    let claimMethod: String     // "Open link" | "X handle" | "Email address"
    let claimableBy: String     // empty when unprotected
    let amountFormatted: String // e.g. "-$25.00"
    let counterparty: String    // user's own handle (sender)
    let createdOn: String       // already formatted by TS
    let expirationStatus: String // e.g. "Expires in 7 days"
}

/// Hosts `ActivityTransactionDetailSheet` configured for paylink-awaiting-claim,
/// rendered as the `step == "success"` case in `SendFundsLinkContentView`.
/// Forwards the sheet's events to the existing bridge events
/// (`onCopyLink`, `onShareLink`, `onCancelPaylink`, `onDone`).
struct PaymentLinkSuccessStep: View {
    let detail: PaylinkSuccessDetail
    var onDone: () -> Void = {}
    var onCopyLink: () -> Void = {}
    var onShareLink: () -> Void = {}
    var onCancelReclaim: () -> Void = {}

    var body: some View {
        ActivityTransactionDetailSheet(
            detail: txDetail,
            onClose: onDone,
            onCopyLink: onCopyLink,
            onShareLink: onShareLink,
            onCancelReclaim: onCancelReclaim
        )
    }

    private var txDetail: ActivityTxDetail {
        ActivityTxDetail(
            id: "paylink-success",
            kind: .paylink,
            counterparty: detail.counterparty,
            amount: detail.amountFormatted,
            createdOn: detail.createdOn,
            transactionId: "Pending",
            state: .awaitingClaim,
            steps: [
                ActivityTxStep(label: "Link created", status: .done, trailing: detail.createdOn),
                ActivityTxStep(label: "Status", status: .upcoming, trailing: detail.expirationStatus),
            ],
            paylink: ActivityTxPaylinkInfo(
                claimURL: detail.claimURL,
                claimURLSuffix: detail.claimURLSuffix,
                claimMethod: detail.claimMethod,
                claimableBy: detail.claimableBy,
                createdAt: detail.createdOn,
                expirationStatus: detail.expirationStatus
            ),
            bottomAction: .cancelReclaim
        )
    }
}

// MARK: - Preview

#Preview("Unprotected") {
    PaymentLinkSuccessStep(
        detail: PaylinkSuccessDetail(
            claimURL: "claim.zk.money/TqJhPA29zWKU5",
            claimURLSuffix: "",
            claimMethod: "Open link",
            claimableBy: "",
            amountFormatted: "-$25.00",
            counterparty: "@honktheg00se",
            createdOn: "25-02-2026 20:54:26",
            expirationStatus: "Expires in 7 days"
        ),
        onDone: { print("done") },
        onCopyLink: { print("copy_link") },
        onShareLink: { print("share_link") },
        onCancelReclaim: { print("cancel_reclaim") }
    )
}

#Preview("Protected (email)") {
    PaymentLinkSuccessStep(
        detail: PaylinkSuccessDetail(
            claimURL: "claim.zk.money/AbCdEfGhIjK12",
            claimURLSuffix: "(...)",
            claimMethod: "Email address",
            claimableBy: "alice@example.com",
            amountFormatted: "-$100.00",
            counterparty: "@honktheg00se",
            createdOn: "25-02-2026 20:54:26",
            expirationStatus: "Expires in 30 days"
        ),
        onDone: { print("done") },
        onCopyLink: { print("copy_link") },
        onShareLink: { print("share_link") },
        onCancelReclaim: { print("cancel_reclaim") }
    )
}
