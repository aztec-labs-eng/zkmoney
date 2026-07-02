package xyz.obsidion.nativeui.models

import org.json.JSONObject

/**
 * One row in the contact chat history. Each role corresponds to a different
 * bubble treatment in `ContactChatBubble`. [dateLabel] drives the date
 * separator; the chat list groups consecutive entries that share a label.
 * Mirrors ios/Models/ContactChatMessage.swift.
 */
data class ContactChatMessage(
    val id: String,
    /** e.g. "03 February" */
    val dateLabel: String,
    /** e.g. "11:15" or "Pending" */
    val timeLabel: String,
    /** e.g. "+$25.23" / "-$23.57" */
    val amount: String,
    val role: Role,
) {
    sealed class Role {
        data class IncomingReceive(val status: Status) : Role()
        data class OutgoingSend(val status: Status) : Role()
        data object OutgoingRequest : Role()
        data object IncomingRequest : Role()

        /**
         * An outgoing request the contact rejected (left, strikethrough amount,
         * "Rejected" pill). A fulfilled outgoing request instead maps to
         * [IncomingReceive] (the requester received the funds).
         */
        data object DeclinedRequest : Role()

        /** Onchain transfer out of the wallet (right-aligned, gradient bubble). */
        data class Withdrawal(val status: Status) : Role()

        /** Onchain transfer into the wallet (left-aligned, white-10% bubble). */
        data class Deposit(val status: Status) : Role()
    }

    enum class Status { Confirmed, Pending, Failed, Cancelled }
}

/**
 * Wire shape for chat messages crossing the bridge. Roles are encoded as
 * short strings: `received-confirmed`, `received-pending`, `received-failed`,
 * `received-cancelled`, `sent-confirmed`, `sent-pending`, `sent-failed`,
 * `sent-cancelled`, `request-out`, `request-in`, `withdrawal-confirmed`,
 * `withdrawal-pending`, `withdrawal-failed`, `withdrawal-cancelled`,
 * `deposit-confirmed`, `deposit-pending`, `deposit-failed`, `deposit-cancelled`.
 */
data class ContactChatMessageDTO(
    val id: String,
    val dateLabel: String,
    val timeLabel: String,
    val amount: String,
    val role: String,
) {
    val resolved: ContactChatMessage?
        get() {
            val role: ContactChatMessage.Role = when (this.role) {
                "received-confirmed" -> ContactChatMessage.Role.IncomingReceive(ContactChatMessage.Status.Confirmed)
                "received-pending" -> ContactChatMessage.Role.IncomingReceive(ContactChatMessage.Status.Pending)
                "received-failed" -> ContactChatMessage.Role.IncomingReceive(ContactChatMessage.Status.Failed)
                "received-cancelled" -> ContactChatMessage.Role.IncomingReceive(ContactChatMessage.Status.Cancelled)
                "sent-confirmed" -> ContactChatMessage.Role.OutgoingSend(ContactChatMessage.Status.Confirmed)
                "sent-pending" -> ContactChatMessage.Role.OutgoingSend(ContactChatMessage.Status.Pending)
                "sent-failed" -> ContactChatMessage.Role.OutgoingSend(ContactChatMessage.Status.Failed)
                "sent-cancelled" -> ContactChatMessage.Role.OutgoingSend(ContactChatMessage.Status.Cancelled)
                "request-out" -> ContactChatMessage.Role.OutgoingRequest
                "request-in" -> ContactChatMessage.Role.IncomingRequest
                "request-declined" -> ContactChatMessage.Role.DeclinedRequest
                "withdrawal-confirmed" -> ContactChatMessage.Role.Withdrawal(ContactChatMessage.Status.Confirmed)
                "withdrawal-pending" -> ContactChatMessage.Role.Withdrawal(ContactChatMessage.Status.Pending)
                "withdrawal-failed" -> ContactChatMessage.Role.Withdrawal(ContactChatMessage.Status.Failed)
                "withdrawal-cancelled" -> ContactChatMessage.Role.Withdrawal(ContactChatMessage.Status.Cancelled)
                "deposit-confirmed" -> ContactChatMessage.Role.Deposit(ContactChatMessage.Status.Confirmed)
                "deposit-pending" -> ContactChatMessage.Role.Deposit(ContactChatMessage.Status.Pending)
                "deposit-failed" -> ContactChatMessage.Role.Deposit(ContactChatMessage.Status.Failed)
                "deposit-cancelled" -> ContactChatMessage.Role.Deposit(ContactChatMessage.Status.Cancelled)
                else -> return null
            }
            return ContactChatMessage(
                id = id,
                dateLabel = dateLabel,
                timeLabel = timeLabel,
                amount = amount,
                role = role,
            )
        }

    companion object {
        fun fromJson(obj: JSONObject): ContactChatMessageDTO = ContactChatMessageDTO(
            id = obj.getString("id"),
            dateLabel = obj.getString("dateLabel"),
            timeLabel = obj.getString("timeLabel"),
            amount = obj.getString("amount"),
            role = obj.getString("role"),
        )
    }
}
