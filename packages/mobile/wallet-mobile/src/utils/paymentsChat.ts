import type { Transaction } from "@obsidion/front-core"
import { depositAmounts } from "@obsidion/front-core"
import { QueueStatus } from "@obsidion/core/constants"
import type { NativeContactChatMessageDTO, NativeContactPayload } from "../../modules/native-ui"
import type { SIPADepositRecord, WithdrawalRecord } from "@obsidion/front-core"
import type { PaymentRequest } from "./requestStorage"
import { l2ExplorerTxUrl } from "./explorer"

export interface SelectedContact {
  id: string
  name: string
  tag: string
  address?: string
  addressKind?: "aztec-l2" | "ethereum-l1"
  provenance?: "deposit-attested" | "saved-recipient"
}

type ChatTransferStatus = "pending" | "confirmed" | "failed" | "cancelled"

export interface PaylinkChatItem {
  id: string
  contactTag?: string
  counterpartyAddress?: string
  amount: number | string
  direction: "outgoing" | "incoming"
  status: ChatTransferStatus
  createdAt: number
}

export interface BuildChatMessageSources {
  transactions?: Transaction[]
  requests?: PaymentRequest[]
  bridge?: {
    /** SIPA-path deposits; self-initiated records match by sender walletAddress. */
    sipaDeposits?: SIPADepositRecord[]
    /** L2→L1 withdrawals; match by recipient L1 address. */
    withdrawals?: WithdrawalRecord[]
  }
  paylinks?: PaylinkChatItem[]
}

export function buildNativeContactPayload(
  selectedContact: SelectedContact | null,
  avatarColorsForKey: (key: string) => [string, string],
): NativeContactPayload | null {
  if (!selectedContact) return null

  const isL1 = selectedContact.addressKind === "ethereum-l1"
  return {
    id: selectedContact.id,
    name: selectedContact.name,
    tag: isL1
      ? (selectedContact.address ?? selectedContact.tag)
      : `@${selectedContact.tag}.zk.money`,
    address: selectedContact.address,
    addressKind: selectedContact.addressKind ?? "aztec-l2",
    provenance: selectedContact.provenance,
    avatarColorHex: avatarColorsForKey(isL1 ? selectedContact.id : selectedContact.tag),
  }
}

export function buildChatMessages(
  selectedContact: SelectedContact | null,
  sources: BuildChatMessageSources = {},
): NativeContactChatMessageDTO[] {
  if (!selectedContact) return []

  const contactAddress = selectedContact.address
  const transactions = sources.transactions ?? []
  const requests = sources.requests ?? []
  const bridgeHistory = sources.bridge ?? {}
  const paylinks = sources.paylinks ?? []
  const messages: Array<NativeContactChatMessageDTO & { _ts: number }> = []

  if (selectedContact.addressKind === "ethereum-l1") {
    if (!contactAddress) return []
    const contactAddressLower = contactAddress.toLowerCase()

    for (const deposit of bridgeHistory.sipaDeposits ?? []) {
      if (deposit.walletAddress?.toLowerCase() !== contactAddressLower) continue
      // resolved: the address was minted but nothing observable happened yet —
      // hidden like the legacy awaiting_funds until funding/broadcast lands.
      if (deposit.phase === "resolved") continue
      const status = sipaDepositStatus(deposit)
      messages.push({
        id: deposit.sipaAddress,
        dateLabel: formatDateLabel(deposit.startTime),
        timeLabel: sipaTimeLabel(deposit, status),
        amount: `+$${formatAmount(depositAmounts(deposit).netDisplay)}`,
        role: transferRole("received", status),
        _ts: deposit.startTime,
      })
    }

    for (const withdrawal of bridgeHistory.withdrawals ?? []) {
      if (withdrawal.recipient?.toLowerCase() !== contactAddressLower) continue
      const status = bridgeWithdrawalStatus(withdrawal)
      messages.push({
        id: withdrawal.l2TxHash ?? withdrawal.localId,
        dateLabel: formatDateLabel(withdrawal.startTime),
        timeLabel: transferTimeLabel(status, withdrawal.startTime),
        amount: `-$${formatAmount(withdrawal.amount)}`,
        role: transferRole("sent", status),
        // The detail sheet displays `id` as the Transaction ID — the L2 burn
        // tx — so the link points at Aztec Scan, not the L1 release tx.
        explorerUrl: withdrawal.l2TxHash ? l2ExplorerTxUrl(withdrawal.l2TxHash) : undefined,
        _ts: withdrawal.startTime,
      })
    }

    messages.sort((a, b) => a._ts - b._ts)
    return messages.map(({ _ts: _, ...rest }) => rest)
  }

  const renderedTxHashes = new Set<string>()

  if (contactAddress) {
    const filtered = transactions.filter((tx: Transaction) => {
      if (!("token" in tx) || !tx.token) return false
      // Off-chain cancel (aborted during prove, never submitted) leaves a row
      // with detailedStatus=CANCELLED and an empty txHash. The send never
      // happened on-chain, so there's nothing to show in the chat history.
      // On-chain cancel (replacement-cancel mined first) keeps the original
      // txHash and falls through to render as "Cancelled".
      if (tx.detailedStatus === QueueStatus.CANCELLED && !tx.txHash) return false
      const isSend = tx.action === "send"
      const toAddr = isSend && "to" in tx ? (tx as any).to : undefined
      const fromAddr = !isSend && "from" in tx ? (tx as any).from : undefined
      // XMTP receives write `from` as the sender's tag and the canonical L2
      // address as `senderL2Address` — match the latter so they land in the
      // matching contact's chat history.
      const senderL2 = !isSend && "senderL2Address" in tx ? (tx as any).senderL2Address : undefined
      return toAddr === contactAddress || fromAddr === contactAddress || senderL2 === contactAddress
    })

    for (const tx of filtered) {
      const isSend = tx.action === "send"
      const status = transactionStatus(tx)
      const role = transferRole(isSend ? "sent" : "received", status)
      const fiat = "token" in tx ? (tx.token?.amount ?? 0) : 0
      const sign = isSend ? "-" : "+"
      if (tx.txHash) renderedTxHashes.add(tx.txHash.toLowerCase())
      messages.push({
        id: tx.txHash || tx.queueId || String(tx.timestamp),
        dateLabel: formatDateLabel(tx.timestamp),
        timeLabel: transferTimeLabel(status, tx.timestamp),
        amount: `${sign}$${fiat.toFixed(2)}`,
        role,
        explorerUrl: tx.txHash ? l2ExplorerTxUrl(tx.txHash) : undefined,
        _ts: tx.timestamp,
      })
    }
  }

  for (const paylink of paylinks) {
    if (!paylinkMatchesContact(paylink, selectedContact)) continue
    const isOutgoing = paylink.direction === "outgoing"
    messages.push({
      id: paylink.id,
      dateLabel: formatDateLabel(paylink.createdAt),
      timeLabel: transferTimeLabel(paylink.status, paylink.createdAt),
      amount: `${isOutgoing ? "-" : "+"}$${formatPaylinkAmount(paylink.amount)}`,
      role: transferRole(isOutgoing ? "sent" : "received", paylink.status),
      _ts: paylink.createdAt,
    })
  }

  const tag = selectedContact.tag.toLowerCase()
  for (const r of requests) {
    if (r.contactTag.toLowerCase() !== tag) continue

    // Map the request's lifecycle to a bubble. Outgoing requests (the ones the
    // user creates) render pending + terminal states, driven by RequestStorage
    // status: the delivery layer flips a row to fulfilled/declined when the
    // requestee pays or declines over XMTP. Incoming requests render only while
    // pending — once the user pays, the send transaction itself renders the
    // payment (so a fulfilled incoming row would double-show), and a declined
    // incoming request is hidden.
    let role: NativeContactChatMessageDTO["role"] | null = null
    let amount = `${r.direction === "outgoing" ? "-" : "+"}$${r.amount.toFixed(2)}`
    if (r.status === "pending") {
      role = r.direction === "outgoing" ? "request-out" : "request-in"
    } else if (r.direction === "outgoing" && r.status === "fulfilled") {
      // The contact paid the request → the user received the funds (Received ✓).
      // The payment arrives twice over XMTP: a `request-fulfilled` flip and the
      // transfer itself (same tx hash). Once the transfer renders as a
      // transaction bubble it takes precedence — drop the request row. Until
      // then the request row is the only "Received" record, so keep it.
      if (r.fulfillmentTxHash && renderedTxHashes.has(r.fulfillmentTxHash.toLowerCase())) continue
      role = "received-confirmed"
      amount = `+$${r.amount.toFixed(2)}`
    } else if (r.direction === "outgoing" && r.status === "declined") {
      // The contact rejected the request (strikethrough "Rejected" bubble).
      role = "request-declined"
      amount = `$${r.amount.toFixed(2)}`
    }
    // cancelled (and non-pending incoming) requests don't surface in the chat.
    if (!role) continue

    messages.push({
      id: r.id,
      dateLabel: formatDateLabel(r.createdAt),
      timeLabel: formatTimeLabel(r.createdAt),
      amount,
      role,
      _ts: r.createdAt,
    })
  }

  messages.sort((a, b) => a._ts - b._ts)
  return messages.map(({ _ts: _, ...rest }) => rest)
}

function bridgeWithdrawalStatus(record: WithdrawalRecord): ChatTransferStatus {
  if (record.phase === "failed") return "failed"
  return record.phase === "done" ? "confirmed" : "pending"
}

function sipaDepositStatus(record: SIPADepositRecord): ChatTransferStatus {
  if (record.phase === "failed") return "failed"
  // recovered = the funds left the SIPA back to an L1 wallet — settled, not pending.
  if (record.phase === "claimed" || record.phase === "recovered") return "confirmed"
  return "pending"
}

function sipaTimeLabel(record: SIPADepositRecord, status: ChatTransferStatus): string {
  // A recoverable deposit is permanently stuck for the sweep path (e.g. at or
  // below the fee floor) — "Pending" would promise progress that will never come.
  if (record.phase === "recoverable") return "Needs recovery"
  if (record.phase === "recovered") return "Recovered"
  return transferTimeLabel(status, record.startTime)
}

function transactionStatus(tx: Transaction): ChatTransferStatus {
  // CANCELLED detailedStatus shadows the legacy "failed" status. Off-chain
  // cancels are filtered upstream via the empty-txHash guard, so any
  // CANCELLED row reaching this function is an on-chain cancel (replacement
  // mined first) and should render as "Cancelled" rather than "Failed".
  if (tx.detailedStatus === QueueStatus.CANCELLED) {
    return "cancelled"
  }
  if (tx.status === "failed" || tx.detailedStatus === QueueStatus.FAILED) {
    return "failed"
  }
  if (tx.status === "pending" || tx.detailedStatus === QueueStatus.PENDING) {
    return "pending"
  }
  return "confirmed"
}

function transferRole(
  direction: "sent" | "received",
  status: ChatTransferStatus,
): NativeContactChatMessageDTO["role"] {
  return `${direction}-${status}` as NativeContactChatMessageDTO["role"]
}

function transferTimeLabel(status: ChatTransferStatus, timestamp: number): string {
  if (status === "pending") return "Pending"
  if (status === "failed") return "Failed"
  if (status === "cancelled") return "Cancelled"
  return formatTimeLabel(timestamp)
}

function paylinkMatchesContact(
  paylink: PaylinkChatItem,
  selectedContact: SelectedContact,
): boolean {
  if (paylink.contactTag?.toLowerCase() === selectedContact.tag.toLowerCase()) return true
  if (!paylink.counterpartyAddress || !selectedContact.address) return false
  return paylink.counterpartyAddress.toLowerCase() === selectedContact.address.toLowerCase()
}

function formatAmount(value: string): string {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed.toFixed(2) : "0.00"
}

function formatPaylinkAmount(value: number | string): string {
  if (typeof value === "number") return Number.isFinite(value) ? value.toFixed(2) : "0.00"
  return formatAmount(value)
}

export function formatDateLabel(timestamp: number): string {
  const date = new Date(timestamp)
  const today = new Date()
  if (
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  ) {
    return "Today"
  }
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000)
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return "Yesterday"
  }
  const day = date.getDate().toString().padStart(2, "0")
  const month = date.toLocaleString("en-US", { month: "long" })
  return `${day} ${month}`
}

export function formatTimeLabel(timestamp: number): string {
  const date = new Date(timestamp)
  const hh = date.getHours().toString().padStart(2, "0")
  const mm = date.getMinutes().toString().padStart(2, "0")
  return `${hh}:${mm}`
}
