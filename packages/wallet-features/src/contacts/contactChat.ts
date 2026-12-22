// hermes-check: skipped until S9 -- ZKM-2271
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import {
  contactRowFromEntry,
  isPaymentContactEntry,
  type ChatContact,
  type ChatItem,
  type ChatRole,
  type Contact,
} from "@obsidion/front-core/headless"
import { fmt } from "../fmt"
import { formatDateLabel, formatTimeLabel } from "../dateLabels"
import { assetFigure } from "../format"
import { usdCents } from "../money"
import copy from "./contactChat.copy"

export interface ChatMessage {
  id: string
  dateLabel: string
  time: string
  amount: string
  role: ChatRole
  status?: ChatItem["status"]
  memo?: string
  item: ChatItem
}

export function chatContactOf(entry: Contact): ChatContact {
  if (isPaymentContactEntry(entry)) {
    const row = contactRowFromEntry(entry)
    const party = { address: row.address, retiredAddresses: entry.retiredAddresses }
    return row.addressKind === "ethereum-l1"
      ? { ...party, addressKind: row.addressKind }
      : { ...party, tag: row.tag, addressKind: row.addressKind }
  }
  return { tag: entry.tag ?? entry.name, addressKind: "aztec-l2" }
}

export function chatMessageOf(item: ChatItem, now: number, unit?: string): ChatMessage {
  const figure = ({ atomic, decimals }: { atomic: bigint; decimals: number }) =>
    unit ? assetFigure(atomic, decimals, unit) : usdCents({ atomic, decimals })
  return {
    id: item.id,
    dateLabel: formatDateLabel(item.ts, now),
    time: formatTimeLabel(item.ts),
    amount:
      item.amount === "detecting"
        ? copy.detecting
        : `${item.amount.sign}${figure(item.amount.money)}`,
    role: item.role,
    status: item.status,
    memo: item.memo,
    item,
  }
}

export interface BubbleView {
  side: "out" | "in"
  label: string
  amount: string
  meta: string
  metaTone: "default" | "error"
  struck: boolean
}

export function bubbleOf(message: ChatMessage, name: string, onchain: boolean): BubbleView {
  const { role, time, status } = message
  const { label, meta } = copy
  const plain = message.amount.replace(/^[+-]/, "")
  const base = { metaTone: "default" as const, struck: false, amount: plain }
  if (role === "request-in")
    return {
      ...base,
      side: "in",
      label: fmt(label.requested, { name }),
      meta: fmt(meta.unpaid, { time }),
    }
  if (role === "request-paid")
    return {
      ...base,
      side: "in",
      label: fmt(label.requested, { name }),
      meta: fmt(meta.paid, { time }),
    }
  if (role === "request-out")
    return { ...base, side: "out", label: label.youRequested, meta: fmt(meta.unpaid, { time }) }
  if (role === "request-declined")
    return {
      ...base,
      side: "out",
      label: label.youRequested,
      meta: fmt(meta.declined, { time }),
      metaTone: "error",
      struck: true,
    }
  const out = role.startsWith("sent-")
  const side = out ? "out" : "in"
  const words = onchain
    ? fmt(out ? label.withdrawal : label.deposit, { name })
    : out
    ? label.youSent
    : fmt(label.sentYou, { name })
  const amount = onchain && !out ? message.amount : plain
  const bubble = { ...base, side, label: words, amount } as const
  if (status === "failed" || status === "cancelled")
    return { ...bubble, meta: fmt(meta[status], { time }), metaTone: "error", struck: true }
  if (status === "proving" || status === "pending")
    return { ...bubble, meta: out ? meta.sending : meta.arriving }
  if (status) return { ...bubble, meta: meta[status] }
  return { ...bubble, meta: time }
}

export type ThreadEntry =
  | { kind: "day"; key: string; label: string }
  | { kind: "message"; key: string; message: ChatMessage }

export function withDays(messages: readonly ChatMessage[]): ThreadEntry[] {
  return messages.flatMap((message, i): ThreadEntry[] => {
    const entry: ThreadEntry = { kind: "message", key: `${message.id}-${i}`, message }
    if (i > 0 && messages[i - 1]!.dateLabel === message.dateLabel) return [entry]
    return [{ kind: "day", key: `day-${i}`, label: message.dateLabel }, entry]
  })
}
