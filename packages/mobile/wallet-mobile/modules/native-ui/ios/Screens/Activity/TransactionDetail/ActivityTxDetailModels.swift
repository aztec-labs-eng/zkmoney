import SwiftUI

enum ActivityTxKind {
    case deposit
    case withdrawal
    case transferSent
    case transferReceived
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
}

extension ActivityTxDetail {
    static func from(transaction tx: HomeTransaction) -> ActivityTxDetail {
        let kind: ActivityTxKind
        switch tx.kind {
        case .deposit: kind = .deposit
        case .withdraw: kind = .withdrawal
        case .sent, .outgoingLink: kind = .transferSent
        case .received, .incomingRequest: kind = .transferReceived
        }

        let isPending = tx.pending || tx.kind == .incomingRequest || tx.kind == .outgoingLink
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
            case .transferSent, .transferReceived:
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
