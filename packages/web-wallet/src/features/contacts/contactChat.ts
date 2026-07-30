/**
 * Pure assembly glue for the contact detail payments chat (R15): maps a stored contact and the web
 * data sources onto the shared `buildChatMessages`, and maps chat roles onto bubble presentation.
 * UI-free so vitest covers it without DOM.
 */
import { Network } from "@obsidion/sdk"
import {
  buildChatMessages,
  contactRowFromEntry,
  isPaymentContactEntry,
  type ChatMessage,
  type ChatMessageRole,
  type Contact,
  type PaylinkChatItem,
  type PaymentRequest,
  type SIPADepositRecord,
  type SelectedContact,
  type Transaction,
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

/** L2 explorer tx-effects link builder; same network mapping as mobile's explorer helper. */
export function l2TxUrlFor(network: Network, nodeUrl: string): (txHash: string) => string {
  const base =
    network === Network.MAINNET
      ? "https://aztecscan.xyz/tx-effects/"
      : network === Network.SANDBOX
      ? `${nodeUrl}/tx-effects/`
      : "https://testnet.aztecscan.xyz/tx-effects/"
  return (txHash) => `${base}${txHash}`
}

/** The R15 record kinds. Withdrawals are absent by construction — web has no withdraw flow. */
export interface ContactChatSources {
  transactions?: Transaction[]
  requests?: PaymentRequest[]
  sipaDeposits?: SIPADepositRecord[]
  paylinks?: PaylinkChatItem[]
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
      bridge: { sipaDeposits: sources.sipaDeposits },
      paylinks: sources.paylinks,
    },
    txUrl,
  )
}

/** Bubble presentation for a chat role, mirroring mobile's `ContactChatBubble` treatments. */
export interface BubbleView {
  side: "left" | "right"
  label: string
  /** Purple→cyan gradient fill (outgoing); left bubbles render on glass. */
  gradient: boolean
  /** Strikethrough amount (rejected outgoing request). */
  struck: boolean
}

export function bubbleViewOf(role: ChatMessageRole): BubbleView {
  if (role === "request-out")
    return { side: "right", label: "Requested", gradient: true, struck: false }
  if (role === "request-in")
    return { side: "left", label: "Is requesting", gradient: false, struck: false }
  if (role === "request-declined")
    return { side: "left", label: "Rejected", gradient: false, struck: true }
  if (role.startsWith("sent-"))
    return { side: "right", label: "Sent", gradient: true, struck: false }
  return { side: "left", label: "Received", gradient: false, struck: false }
}
