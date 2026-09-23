import SwiftUI

enum ActivityTxKind {
    case deposit           // L1 → L2
    case withdrawal        // L2 → L1
    case transferSent      // L2 → L2, outgoing
    case transferReceived  // L2 → L2, incoming
    case paylink           // shared payment link awaiting/claimed
    case incomingRequest   // contact asking the user to pay — hero shows their avatar
    case paidRequestLink   // fulfilled outgoing request link — identity card shows who paid
}

enum ActivityTxStepStatus {
    case done
    case active
    case upcoming
}

struct ActivityTxStep: Identifiable {
    let id = UUID()
    let label: String
    let status: ActivityTxStepStatus
    var trailing: String? = nil
}

enum ActivityTxState {
    case pending(progress: Double, timeRemaining: String)
    case completed
    case awaitingClaim
    /// The tx was cancelled before it mined. Renders a muted gray-red
    /// "Cancelled" pill (mapped from `QueueStatus.CANCELLED`).
    case cancelled
}

/// What the bottom of the detail sheet renders. `none` keeps the sheet bare
/// (used for confirmed receives and any other completed-state surface where
/// there's nothing for the user to act on).
enum ActivityTxBottomAction {
    case cancelRequest     // "Cancel request"
    case cancelReclaim     // "Cancel & reclaim funds" (paylink awaiting claim)
    case acceptDecline     // dual Decline / Accept buttons
    case viewOnEtherscan   // Explorer CTA for bridge deposit/withdraw detail sheets
    case none
}

struct ActivityTxAvatar {
    let name: String
    let colors: [Color]
}

struct ActivityTxInfoRow: Identifiable {
    let id = UUID()
    let label: String
    let value: String
    var opensExplorer: Bool = false
    /// Block-explorer URL for the row's value. When set, the row renders as a
    /// tappable link firing `onOpenExplorer`.
    var url: String? = nil
}

struct ActivityTxPaylinkInfo {
    let claimURL: String       // e.g. "https://paylink.zk.money/claim#<payload>"
    let claimURLSuffix: String // e.g. "(...)"
    let claimMethod: String    // e.g. "Email address" / "Open link"
    let claimableBy: String    // e.g. "alice@example.com"; empty when unprotected
    let createdAt: String      // e.g. "25-02-2026 20:54:26"
    let expirationStatus: String // e.g. "Expires in 3 days · 16 Feb, 16:42"
    /// Creator-side refund eligibility. When true the detail sheet shows an
    /// enabled "Reclaim funds" CTA; when false it shows a disabled CTA with
    /// `refundDisabledReason`.
    var refundEligible: Bool = false
    var refundLabel: String? = nil
    var refundDisabledReason: String? = nil
    /// Coarse claim-lifecycle state for the status pill. Nil for legacy rows
    /// whose DTO predates the field.
    var paylinkStatus: PaylinkStatusKind? = nil
}

/// Claim-lifecycle state for a sent paylink, mirrored from the wire DTO's
/// `paylinkStatus` string. Drives the status pill's label, icon, and accent.
enum PaylinkStatusKind: String {
    case awaitingClaim
    case claimed
    case refunded
    case migrated
    case expired

    /// Lenient decode from the optional wire string; nil for missing/unknown.
    init?(wire: String?) {
        guard let wire else { return nil }
        self.init(rawValue: wire)
    }

    var label: String {
        switch self {
        case .awaitingClaim: return "Unclaimed"
        case .claimed: return "Claimed"
        case .refunded: return "Refunded"
        case .migrated: return "Migrated"
        case .expired: return "Expired"
        }
    }

    var icon: String {
        switch self {
        case .awaitingClaim: return "clock.fill"
        case .claimed: return "checkmark.circle.fill"
        case .refunded: return "arrow.uturn.backward.circle.fill"
        case .migrated: return "arrow.up.forward.circle.fill"
        case .expired: return "exclamationmark.circle.fill"
        }
    }

    var accent: Color {
        switch self {
        case .awaitingClaim: return AppTheme.accentGold
        case .claimed: return AppTheme.accentGreen
        case .refunded: return .white
        case .migrated: return AppTheme.accentGreen
        case .expired: return AppTheme.accentPink
        }
    }
}

struct ActivityTxDetail: Identifiable {
    let id: String
    let kind: ActivityTxKind
    let counterparty: String
    let amount: String
    let createdOn: String
    let transactionId: String
    let state: ActivityTxState
    let steps: [ActivityTxStep]
    var paylink: ActivityTxPaylinkInfo? = nil
    /// Override the default "Created on / Transaction ID" rows. Used by
    /// paylink + chat-tap flows to surface custom rows (From / Claim method / …).
    var infoRowsOverride: [ActivityTxInfoRow]? = nil
    /// Optional one-row "Status" table rendered below the info table — used
    /// for pending requests ("Pending, expires in 3 days").
    var pendingStatus: String? = nil
    /// Avatar shown in the hero in place of the SF Symbol icon.
    var heroAvatar: ActivityTxAvatar? = nil
    /// Subtitle override for the hero (e.g. "Cypher Girl is requesting").
    var heroSubtitleOverride: String? = nil
    /// Full contact identity attached to this row (when the counterparty
    /// resolves to a saved contact). When set, the hero swaps from the
    /// up/down-arrow icon to a tappable contact identity card (avatar +
    /// caption). Tapping fires `onShowContact` up to React, which closes
    /// the tx-detail sheet and navigates to the contact's chat in the
    /// payments tab via the `?openContactId=<id>` handoff.
    var contact: PaymentContact? = nil
    /// What the bottom of the sheet renders — defaults to `delete` for completed
    /// transfers, `cancelReclaim` for paylinks awaiting claim, `none` otherwise.
    var bottomAction: ActivityTxBottomAction? = nil
    /// Optional explorer URL for bridge transaction detail CTAs.
    var explorerUrl: String? = nil
    /// High-level pill rendered at the top of the detail sheet. Pre-derived
    /// in `transformTransactions` from `detailedStatus`. Nil for rows without
    /// async-send wiring (deposits, withdrawals, legacy persisted transfers);
    /// the pill falls back to the existing `state`-based mapping.
    var highLevelStatus: ActivityTxHighLevelStatus? = nil
}

enum ActivityTxHighLevelStatus: String {
    case pending
    case successful
    case failed
    case cancelled
}

extension ActivityTxDetail {
    static func from(transaction tx: HomeTransaction) -> ActivityTxDetail {
        let kind: ActivityTxKind
        switch tx.kind {
        case .deposit: kind = .deposit
        case .withdraw: kind = .withdrawal
        case .sent, .outgoingRequest: kind = .transferSent
        case .outgoingLink: kind = .paylink
        case .received, .incomingRequest: kind = .transferReceived
        }

        let isPending =
            tx.pending || tx.kind == .incomingRequest || tx.kind == .outgoingRequest || tx.kind == .outgoingLink
        let state: ActivityTxState = isPending
            ? .pending(progress: 0.3, timeRemaining: "3 minutes remaining...")
            : .completed

        return ActivityTxDetail(
            id: tx.id,
            kind: kind,
            counterparty: tx.counterparty,
            amount: tx.amount,
            createdOn: TimestampDisplay.fullLabel(for: tx.timestamp),
            transactionId: isPending ? "Pending" : "0x8f…a3b1",
            state: state,
            steps: steps(for: kind, pending: isPending)
        )
    }

    private static func steps(for kind: ActivityTxKind, pending: Bool) -> [ActivityTxStep] {
        let template: [(String, String?)] = {
            switch kind {
            case .deposit:
                return [
                    ("L1 confirmed", "18:30:02"),
                    ("Detected", "18:31:44"),
                    ("Swept", "18:45:12"),
                    ("Claimed", "20:50:09"),
                    ("Completed", "20:54:26"),
                ]
            case .withdrawal:
                return [
                    ("L2 submitted", "18:30:02"),
                    ("L2 confirmed", "18:31:10"),
                    ("Rollup posted", "18:45:00"),
                    ("L1 confirmed", "20:10:33"),
                    ("Completed", "20:12:04"),
                ]
            case .transferSent, .transferReceived, .paylink, .incomingRequest, .paidRequestLink:
                return [
                    ("Submitted", "18:30:02"),
                    ("Mining on L2", "18:30:18"),
                    ("Confirmed", "18:30:41"),
                    ("Completed", "18:30:42"),
                ]
            }
        }()

        guard pending else {
            return template.map { ActivityTxStep(label: $0.0, status: .done, trailing: $0.1) }
        }

        return template.enumerated().map { index, item in
            let status: ActivityTxStepStatus
            switch index {
            case 0: status = .done
            case 1: status = .active
            default: status = .upcoming
            }
            let showTrailing = status != .active && index >= template.count - 2
            return ActivityTxStep(
                label: item.0,
                status: status,
                trailing: showTrailing
                    ? (status == .done ? item.1 : (index == template.count - 2 ? "3 minutes remaining" : item.1))
                    : nil
            )
        }
    }
}

extension Comparable {
    func clamped(to range: ClosedRange<Self>) -> Self {
        min(max(self, range.lowerBound), range.upperBound)
    }
}
