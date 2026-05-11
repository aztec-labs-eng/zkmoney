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
    var phaseLabel: String? = nil
    var actions: [TransactionRowAction] = []
}
