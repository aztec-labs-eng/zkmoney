import SwiftUI

enum HomeTransactionKind: String {
    case received
    case sent
    case deposit
    case withdraw
    case incomingRequest
    case outgoingLink
}

enum HomeTransactionAvatar {
    case brandGradient
    case brandGradientIcon(systemName: String)
    case image(assetName: String)
}

struct TransactionRowAction {
    enum Style {
        case neutral
        case gradient
    }

    let title: String
    let style: Style
    let onTap: () -> Void
}

struct HomeTransaction: Identifiable {
    let id: String
    let counterparty: String
    var counterpartyBadge: String? = nil
    let timestamp: Date
    let amount: String
    let kind: HomeTransactionKind
    var avatar: HomeTransactionAvatar = .brandGradient
    var pending: Bool = false
    var actions: [TransactionRowAction] = []
    /// U10: race-leg classification of this row. `'send'` (default), `'cancel'`,
    /// `'speedup'`. Drives detail-sheet pairing and lets the activity feed
    /// route a tap to the right detail entry.
    var legKind: String = "send"
    /// U10: whether the row should expose the Cancel affordance. Computed
    /// React-side from `submittedAt + CANCEL_VISIBLE_THRESHOLD_MS`, the row's
    /// terminal status, and the wallet's `IPendingTxStore`.
    var canShowCancel: Bool = false
    /// U10: whether the row should expose the Speed Up affordance. Same inputs
    /// as `canShowCancel` but with the `SPEEDUP_VISIBLE_THRESHOLD_MS` floor.
    var canShowSpeedUp: Bool = false
}
