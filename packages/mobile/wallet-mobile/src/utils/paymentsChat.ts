import type { Transaction } from "@obsidion/front-core"
import { QueueStatus } from "@obsidion/sdk"
import type { NativeContactChatMessageDTO, NativeContactPayload } from "../../modules/native-ui"
import type { DepositRecord } from "../backend"
import type { WithdrawalRecord } from "../backend/bridge"
import type { PaymentRequest } from "./requestStorage"

export interface SelectedContact {
  id: string
  name: string
  tag: string
  address?: string
  addressKind?: "aztec-l2" | "ethereum-l1"
  provenance?: "deposit-attested" | "saved-recipient"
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
    tag: isL1 ? selectedContact.address ?? selectedContact.tag : `@${selectedContact.tag}.zk.money`,
    address: selectedContact.address,
    addressKind: selectedContact.addressKind ?? "aztec-l2",
    provenance: selectedContact.provenance,
    avatarColorHex: avatarColorsForKey(isL1 ? selectedContact.id : selectedContact.tag),
  }
}

export function buildChatMessages(
  selectedContact: SelectedContact | null,
  transactions: Transaction[],
  requests: PaymentRequest[],
  bridgeHistory: {
    deposits?: DepositRecord[]
    withdrawals?: WithdrawalRecord[]
  } = {},
): NativeContactChatMessageDTO[] {
  if (!selectedContact) return []

  const contactAddress = selectedContact.address
  const messages: Array<NativeContactChatMessageDTO & { _ts: number }> = []

  if (selectedContact.addressKind === "ethereum-l1") {
    if (!contactAddress) return []
    const contactAddressLower = contactAddress.toLowerCase()

    for (const deposit of bridgeHistory.deposits ?? []) {
      if (deposit.walletAddress?.toLowerCase() !== contactAddressLower) continue
      // awaiting_funds: EIP-681 deposit whose funds haven't been observed yet —
      // there's nothing to show in the thread until the gateway sees a Transfer.
      // expired: user abandoned past the tracker TTL; revived only on next launch.
      // Both are intentionally hidden in the wallet-history surface.
      if (deposit.phase === "awaiting_funds" || deposit.phase === "expired") continue
      const status = isDepositPending(deposit) ? "pending" : "confirmed"
      messages.push({
        id: deposit.depositAddress,
        dateLabel: formatDateLabel(deposit.startTime),
        timeLabel: status === "pending" ? "Pending" : formatTimeLabel(deposit.startTime),
        amount: `+$${formatAmount(deposit.amount)}`,
        role: status === "pending" ? "received-pending" : "received-confirmed",
        _ts: deposit.startTime,
      })
    }

    for (const withdrawal of bridgeHistory.withdrawals ?? []) {
      if (withdrawal.recipient?.toLowerCase() !== contactAddressLower) continue
      const status = isWithdrawalPending(withdrawal) ? "pending" : "confirmed"
      messages.push({
        id: withdrawal.l2TxHash ?? withdrawal.localId,
        dateLabel: formatDateLabel(withdrawal.startTime),
        timeLabel: status === "pending" ? "Pending" : formatTimeLabel(withdrawal.startTime),
        amount: `-$${formatAmount(withdrawal.amount)}`,
        role: status === "pending" ? "sent-pending" : "sent-confirmed",
        _ts: withdrawal.startTime,
      })
    }

    messages.sort((a, b) => a._ts - b._ts)
    return messages.map(({ _ts: _, ...rest }) => rest)
  }

  if (contactAddress) {
    const filtered = transactions.filter((tx: Transaction) => {
      if (!("token" in tx) || !tx.token) return false
      const isSend = tx.action === "send"
      const toAddr = isSend && "to" in tx ? (tx as any).to : undefined
      const fromAddr = !isSend && "from" in tx ? (tx as any).from : undefined
      return toAddr === contactAddress || fromAddr === contactAddress
    })

    for (const tx of filtered) {
      const isSend = tx.action === "send"
      const status = tx.status === QueueStatus.PENDING ? "pending" : "confirmed"
      const role: NativeContactChatMessageDTO["role"] = isSend
        ? status === "pending"
          ? "sent-pending"
          : "sent-confirmed"
        : status === "pending"
          ? "received-pending"
          : "received-confirmed"
      const fiat = (tx as any).token?.amount ?? 0
      const sign = isSend ? "-" : "+"
      messages.push({
        id: (tx as any).txHash || (tx as any).queueId || String(tx.timestamp),
        dateLabel: formatDateLabel(tx.timestamp),
        timeLabel: status === "pending" ? "Pending" : formatTimeLabel(tx.timestamp),
        amount: `${sign}$${fiat.toFixed(2)}`,
        role,
        _ts: tx.timestamp,
      })
    }
  }

  const tag = selectedContact.tag.toLowerCase()
  for (const r of requests) {
    if (r.contactTag.toLowerCase() !== tag) continue
    if (r.status !== "pending") continue
    const role: NativeContactChatMessageDTO["role"] =
      r.direction === "outgoing" ? "request-out" : "request-in"
    messages.push({
      id: r.id,
      dateLabel: formatDateLabel(r.createdAt),
      timeLabel: formatTimeLabel(r.createdAt),
      amount: `${r.direction === "outgoing" ? "-" : "+"}$${r.amount.toFixed(2)}`,
      role,
      _ts: r.createdAt,
    })
  }

  messages.sort((a, b) => a._ts - b._ts)
  return messages.map(({ _ts: _, ...rest }) => rest)
}

function isDepositPending(record: DepositRecord): boolean {
  return record.phase !== "done" && record.phase !== "failed" && record.phase !== "expired"
}

function isWithdrawalPending(record: WithdrawalRecord): boolean {
  return record.phase !== "done" && record.phase !== "failed"
}

function formatAmount(value: string): string {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed.toFixed(2) : "0.00"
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
