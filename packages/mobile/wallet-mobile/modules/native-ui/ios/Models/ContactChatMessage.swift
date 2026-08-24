import Foundation

/// One row in the contact chat history. Each role corresponds to a different
/// bubble treatment in `ContactChatBubble`. `dateLabel` drives the date
/// separator; the chat list groups consecutive entries that share a label.
struct ContactChatMessage: Identifiable, Hashable {
    let id: String
    let dateLabel: String   // e.g. "03 February"
    let timeLabel: String   // e.g. "11:15" or "Pending"
    let amount: String      // e.g. "+$25.23" / "-$23.57"
    let role: Role
    /// Block-explorer URL for the message's tx hash. Nil when `id` isn't an
    /// on-chain tx (requests, paylinks) — the detail sheet's Transaction ID
    /// row is then not tappable.
    var explorerUrl: String? = nil

    enum Role: Hashable {
        case incomingReceive(status: Status)
        case outgoingSend(status: Status)
        case outgoingRequest
        case incomingRequest
        /// An outgoing request the contact rejected (left, strikethrough amount,
        /// "Rejected" pill). A fulfilled outgoing request instead maps to
        /// `incomingReceive` (the requester received the funds).
        case declinedRequest
        /// Onchain transfer out of the wallet (right-aligned, gradient bubble).
        case withdrawal(status: Status)
        /// Onchain transfer into the wallet (left-aligned, white-10% bubble).
        case deposit(status: Status)
    }

    enum Status: Hashable {
        case confirmed
        case pending
        case failed
        case cancelled
    }
}

/// Wire shape for chat messages crossing the bridge. Roles are encoded as
/// short strings: `received-confirmed`, `received-pending`, `received-failed`,
/// `received-cancelled`, `sent-confirmed`, `sent-pending`, `sent-failed`,
/// `sent-cancelled`, `request-out`, `request-in`, `request-paid` (dropped),
/// `request-declined`, `withdrawal-confirmed`,
/// `withdrawal-pending`, `withdrawal-failed`, `withdrawal-cancelled`,
/// `deposit-confirmed`, `deposit-pending`, `deposit-failed`, `deposit-cancelled`.
struct ContactChatMessageDTO: Codable {
    let id: String
    let dateLabel: String
    let timeLabel: String
    let amount: String
    let role: String
    var explorerUrl: String? = nil

    var resolved: ContactChatMessage? {
        let role: ContactChatMessage.Role
        switch self.role {
        case "received-confirmed":    role = .incomingReceive(status: .confirmed)
        case "received-pending":      role = .incomingReceive(status: .pending)
        case "received-failed":       role = .incomingReceive(status: .failed)
        case "received-cancelled":    role = .incomingReceive(status: .cancelled)
        case "sent-confirmed":        role = .outgoingSend(status: .confirmed)
        case "sent-pending":          role = .outgoingSend(status: .pending)
        case "sent-failed":           role = .outgoingSend(status: .failed)
        case "sent-cancelled":        role = .outgoingSend(status: .cancelled)
        case "request-out":           role = .outgoingRequest
        case "request-in":            role = .incomingRequest
        case "request-declined":      role = .declinedRequest
        // Mobile has no paid-request bubble; the send transfer already renders the payment.
        case "request-paid":          return nil
        case "withdrawal-confirmed":  role = .withdrawal(status: .confirmed)
        case "withdrawal-pending":    role = .withdrawal(status: .pending)
        case "withdrawal-failed":     role = .withdrawal(status: .failed)
        case "withdrawal-cancelled":  role = .withdrawal(status: .cancelled)
        case "deposit-confirmed":     role = .deposit(status: .confirmed)
        case "deposit-pending":       role = .deposit(status: .pending)
        case "deposit-failed":        role = .deposit(status: .failed)
        case "deposit-cancelled":     role = .deposit(status: .cancelled)
        default: return nil
        }
        return ContactChatMessage(
            id: id,
            dateLabel: dateLabel,
            timeLabel: timeLabel,
            amount: amount,
            role: role,
            explorerUrl: explorerUrl
        )
    }
}
