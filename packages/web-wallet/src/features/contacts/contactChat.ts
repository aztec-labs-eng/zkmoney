/**
 * Pure assembly glue for the contact detail payments chat (R15): maps a stored contact and the web
 * data sources onto the shared `buildChatMessages`, and maps chat roles onto bubble presentation.
 * UI-free so vitest covers it without DOM.
 */
import {
  buildChatMessages,
  contactRowFromEntry,
  isPaymentContactEntry,
  type ChatMessage,
  type ChatMessageRole,
  type Contact,
  type PaymentRequest,
  type SIPADepositRecord,
  type SelectedContact,
  type Transaction,
  type WithdrawalRecord,
} from "@obsidion/front-core"

/** Chat identity for a stored contact. Pending-handshake rows have no payable address — they
 *  select tag-only, so the chat stays empty until the handshake completes. */
export function selectedContactOf(entry: Contact): SelectedContact {
  if (isPaymentContactEntry(entry)) {
    const row = contactRowFromEntry(entry)
    return {
      id: row.id,
      name: row.name,
      tag: row.tag,
      address: row.address,
      addressKind: row.addressKind,
      provenance: row.provenance,
    }
  }
  const tag = entry.tag ?? entry.name
  return { id: tag, name: entry.name, tag, addressKind: "aztec-l2" }
}

/** The web data sources the contact chat merges. Paylink rows arrive through `transactions`. */
export interface ContactChatSources {
  transactions?: Transaction[]
  requests?: PaymentRequest[]
  sipaDeposits?: SIPADepositRecord[]
  withdrawals?: WithdrawalRecord[]
}

export function buildContactChat(
  entry: Contact,
  sources: ContactChatSources,
  txUrl?: (txHash: string) => string,
): ChatMessage[] {
  return buildChatMessages(
    selectedContactOf(entry),
    {
      transactions: sources.transactions,
      requests: sources.requests,
      bridge: { sipaDeposits: sources.sipaDeposits, withdrawals: sources.withdrawals },
    },
    txUrl,
  )
}

/** Bubble presentation for a chat role, mirroring mobile's `ContactChatBubble` treatments. */
export interface BubbleView {
  side: "left" | "right"
  label: string
  /** Status-pill icon (web-ds Icon name). */
  icon: "reply" | "forward" | "clock" | "clock-outline" | "reply-slash"
  /** Red tint (declined / failed). */
  error: boolean
  /** Strikethrough amount (rejected request, failed/cancelled transfer). */
  struck: boolean
  /** Settled on-chain — shows the check next to the time. */
  confirmed: boolean
  /** Open request: unsigned amount. */
  request: boolean
  /** Gold pill + action buttons instead of a time (open incoming request). */
  gold: boolean
  /** Time row with a leading clock glyph — outgoing request awaiting the contact. */
  clockTime: boolean
}

export function bubbleViewOf(role: ChatMessageRole): BubbleView {
  const base = {
    error: false,
    struck: false,
    confirmed: false,
    request: false,
    gold: false,
    clockTime: false,
  }
  if (role === "request-out")
    return {
      ...base,
      side: "right",
      label: "Requested",
      icon: "reply",
      request: true,
      clockTime: true,
    }
  if (role === "request-in")
    return { ...base, side: "left", label: "You owe", icon: "clock", request: true, gold: true }
  if (role === "request-declined")
    return {
      ...base,
      side: "left",
      label: "Declined",
      icon: "reply-slash",
      error: true,
      struck: true,
    }
  const side = role.startsWith("sent-") ? "right" : "left"
  const icon = side === "right" ? "forward" : "reply"
  const verb = side === "right" ? "Sent" : "Received"
  if (role.endsWith("-pending")) return { ...base, side, label: "Pending", icon: "clock-outline" }
  if (role.endsWith("-failed") || role.endsWith("-cancelled"))
    return {
      ...base,
      side,
      label: role.endsWith("-failed") ? "Failed" : "Cancelled",
      icon: "reply-slash",
      error: true,
      struck: true,
    }
  return { ...base, side, label: verb, icon, confirmed: true }
}
