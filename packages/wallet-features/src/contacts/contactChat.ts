// hermes-check: skipped until S9 -- ZKM-2271
/**
 * The contact page's thread: who it is with, each chat item as a bubble's words, and the day
 * labels between them.
 */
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
import type { RequestPostState } from "../flows/contacts/requestPosts"
import copy from "./contactChat.copy"

/** One chat bubble. */
export interface ChatMessage {
  id: string
  /** The day it falls on, as "Today" or "03 February". */
  dateLabel: string
  /** "11:15". */
  time: string
  /**
   * Signed dollars, as "+$25.23", an investing asset's units, as "+0.5 ETH", or the copy for an
   * amount not read yet.
   */
  amount: string
  role: ChatRole
  status?: ChatItem["status"]
  memo?: string
  item: ChatItem
}

/** Chat identity for a stored contact. A pending handshake has no payable address yet. */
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

/** `unit` is the symbol the bubble counts in when it moves an investing asset. */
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

/** What a `PaymentBubble` says for one message. */
export interface BubbleView {
  side: "out" | "in"
  label: string
  amount: string
  meta: string
  metaTone: "default" | "error"
  struck: boolean
}

/**
 * A message's bubble. `name` is how the thread names the contact, as "@alex" or "Rainbow"; on an
 * Ethereum address's thread a send is a withdrawal to it and a receive a deposit from it. Only a
 * deposit keeps its "+", as the thread shows funds arriving from outside zk.money. `post` is where a
 * request's own message stands.
 */
export function bubbleOf(
  message: ChatMessage,
  name: string,
  onchain: boolean,
  post?: RequestPostState,
): BubbleView {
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
  if (role === "request-out") {
    const asked = { ...base, side: "out", label: label.youRequested } as const
    if (post === "sending") return { ...asked, meta: meta.sending }
    if (post === "failed") return { ...asked, meta: fmt(meta.failed, { time }), metaTone: "error" }
    return { ...asked, meta: fmt(meta.unpaid, { time }) }
  }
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

/** A chat role as the app's bubble draws it: a status pill, its tint and a delivery mark. */
export interface RoleBubble {
  side: "left" | "right"
  label: string
  icon: "reply" | "forward" | "clock" | "clock-outline" | "reply-slash" | "check"
  /** Red tint (declined / failed). */
  error: boolean
  /** Strikethrough amount (rejected request, failed/cancelled transfer). */
  struck: boolean
  /**
   * Delivery mark beside the time, mirroring the tx's own lifecycle: a spinner while the proof
   * runs, one tick once it is in the mempool, two once mined.
   */
  tick: "none" | "proving" | "sent" | "mined"
  /** Open request: unsigned amount, and the request's actions instead of a time. */
  request: boolean
  /** Request the user has paid: unsigned amount, no arrow, distinct from a transfer. */
  settled: boolean
}

/** `post` is where a request's own message stands. */
export function roleBubbleOf(role: ChatRole, post?: RequestPostState): RoleBubble {
  const base = {
    error: false,
    struck: false,
    tick: "none",
    request: false,
    settled: false,
  } as const
  const { pill } = copy
  if (role === "request-out") {
    const asked = {
      ...base,
      side: "right",
      label: pill.owesYou,
      icon: "clock",
      request: true,
    } as const
    if (post === "sending") return { ...asked, label: pill.pending, icon: "clock-outline" }
    if (post === "failed") return { ...asked, label: pill.failed, error: true }
    return asked
  }
  if (role === "request-in")
    return { ...base, side: "left", label: pill.youOwe, icon: "clock", request: true }
  if (role === "request-paid")
    return { ...base, side: "left", label: pill.youPaid, icon: "check", settled: true }
  if (role === "request-declined")
    return {
      ...base,
      side: "left",
      label: pill.declined,
      icon: "reply-slash",
      error: true,
      struck: true,
    }
  const side = role.startsWith("sent-") ? "right" : "left"
  const icon = side === "right" ? "forward" : "reply"
  const verb = side === "right" ? pill.sent : pill.received
  if (role.endsWith("-proving"))
    return { ...base, side, label: pill.pending, icon: "clock-outline", tick: "proving" }
  if (role.endsWith("-pending"))
    return { ...base, side, label: pill.pending, icon: "clock-outline", tick: "sent" }
  if (role.endsWith("-failed") || role.endsWith("-cancelled"))
    return {
      ...base,
      side,
      label: role.endsWith("-cancelled") ? pill.cancelled : pill.failed,
      icon: "reply-slash",
      error: true,
      struck: true,
    }
  return { ...base, side, label: verb, icon, tick: "mined" }
}

/** The app bubble's time: a transfer's state while it has one, else "11:15". */
export const roleBubbleTime = (message: ChatMessage): string =>
  message.status ? copy.state[message.status] : message.time

export type ThreadEntry =
  | { kind: "day"; key: string; label: string }
  | { kind: "message"; key: string; message: ChatMessage }

/** The messages in order, with the day's label before the first message of each day. */
export function withDays(messages: readonly ChatMessage[]): ThreadEntry[] {
  return messages.flatMap((message, i): ThreadEntry[] => {
    const entry: ThreadEntry = { kind: "message", key: `${message.id}-${i}`, message }
    if (i > 0 && messages[i - 1]!.dateLabel === message.dateLabel) return [entry]
    return [{ kind: "day", key: `day-${i}`, label: message.dateLabel }, entry]
  })
}
