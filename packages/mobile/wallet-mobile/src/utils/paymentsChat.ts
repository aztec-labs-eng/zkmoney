import type { Transaction } from "@obsidion/front-core"
import { QueueStatus } from "@obsidion/core/constants"
import type { NativeContactChatMessageDTO } from "../../modules/native-ui"
import type { PaymentRequest } from "./requestStorage"

export interface SelectedContact {
  id: string
  name: string
  tag: string
  address?: string
}

export function buildChatMessages(
  selectedContact: SelectedContact | null,
  transactions: Transaction[],
  requests: PaymentRequest[],
): NativeContactChatMessageDTO[] {
  if (!selectedContact) return []

  const contactAddress = selectedContact.address
  const messages: Array<NativeContactChatMessageDTO & { _ts: number }> = []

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
