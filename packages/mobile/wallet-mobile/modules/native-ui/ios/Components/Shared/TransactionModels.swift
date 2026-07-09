import SwiftUI

enum HomeTransactionKind: String {
    case received
    case sent
    case deposit
    case withdraw
    case incomingRequest
    case outgoingRequest
    case outgoingLink
}

enum HomeTransactionAvatar {
    case brandGradient
    case brandGradientIcon(systemName: String)
    case image(assetName: String)
    /// `GradientInitialAvatar`-style avatar: gradient circle with the
    /// contact's initial centred. Matches the avatar used in the
    /// transaction-details / contact-profile heroes so a row and its
    /// detail surface use the same visual identity. Populated by the
    /// React layer from `ContactStorage` lookups (transfers).
    case contact(name: String, colors: [Color])
    /// Brand-gradient circle with the Figma chain-link glyph centred —
    /// used by paylink rows ("Sent via link" / "Requested via link").
    case linkGlyph
    /// Brand-gradient circle with the Figma wallet glyph centred — used by
    /// bridge rows (deposits / withdrawals to a linked external wallet).
    case walletGlyph
}

struct TransactionRowAction {
    enum Style {
        case neutral
        case gradient
    }

    let title: String
    let style: Style
    /// Optional leading glyph — only "share" today.
    var icon: String? = nil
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
    /// race-leg classification of this row. `'send'` (default) or
    /// `'cancel'`. Drives detail-sheet pairing and lets the activity feed
    /// route a tap to the right detail entry.
    var legKind: String = "send"
    /// whether the row should expose the Cancel affordance. Computed
    /// React-side from `submittedAt + CANCEL_VISIBLE_THRESHOLD_MS`, the row's
    /// terminal status, and the wallet's `IPendingTxStore`.
    var canShowCancel: Bool = false
}
