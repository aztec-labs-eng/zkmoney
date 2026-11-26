import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import type { ActivityTone, BadgeTone, IconName } from "@obsidion/mobile-ds"
import { exactDollars } from "../amount/amount.ts"
import { fill } from "../fill/fill.ts"
import { dayLabel } from "../time/time.ts"
import { copy } from "./activity.copy.ts"

type Of<K extends ActivityItem["kind"]> = Extract<ActivityItem, { kind: K }>

export type ActivityFilter = keyof typeof copy.filters

export const FILTERS = Object.keys(copy.filters) as ActivityFilter[]

/** Newest-first items under their day's label, as the Activity page groups them. */
export function groupByDay(
  items: readonly ActivityItem[],
  now: number,
): [string, ActivityItem[]][] {
  const groups = new Map<string, ActivityItem[]>()
  for (const item of items) {
    const label = dayLabel(item.ts, now)
    groups.set(label, [...(groups.get(label) ?? []), item])
  }
  return [...groups]
}

/** The web wallet's Activity filters. An unpaid request moves no funds, so it is neither way. */
export function matches(item: ActivityItem, filter: ActivityFilter): boolean {
  const unpaid = item.kind === "request" && !item.paid
  if (filter === "Sent") return item.direction === "out" && !unpaid
  if (filter === "Received") return item.direction === "in" && !unpaid
  if (filter === "Pending") return item.pending
  return true
}

export interface Badge {
  label: string
  tone: BadgeTone
}

/** The badge each label draws, after the web's `STATUS_STYLE`. A label missing here draws none. */
const TONES: Readonly<Record<string, BadgeTone>> = {
  "Failed": "failed",
  "Deposit failed": "failed",
  "Expired": "failed",
  "Needs recovery": "failed",
  "Cancelled": "cancelled",
  "Recovered": "cancelled",
  "Reclaimed": "cancelled",
  "Refunded": "cancelled",
  "Pending": "pending",
  "Awaiting funds": "pending",
  "Receiving": "pending",
  "Crediting": "pending",
  "Cancelling": "pending",
  "Reclaiming": "pending",
  "Migrated": "pending",
  "Unclaimed": "awaitingClaim",
  "Claimed": "paid",
}

const badge = (label: string | undefined): Badge | undefined => {
  const tone = label === undefined ? undefined : TONES[label]
  return tone && label ? { label, tone } : undefined
}

/** A transfer's word on its row: where its funds stand, from the account's side. */
function transferStatus({ state, direction }: Of<"transfer">): Badge {
  const out = direction === "out"
  if (state === "failed") return { label: copy.status.failed, tone: "failed" }
  if (state === "pending") {
    return { label: out ? copy.status.sending : copy.status.receiving, tone: "pending" }
  }
  return { label: out ? copy.title.sent : copy.title.received, tone: "paid" }
}

/** A request link's word. */
const requestStatus = ({ paid }: Of<"request">): Badge =>
  paid ? { label: copy.status.paid, tone: "paid" } : { label: copy.status.unpaid, tone: "request" }

/** `0x1234...cdef`: the web's `truncateMiddle`. */
export const truncateMiddle = (text: string, max: number) => {
  if (text.length <= max) return text
  const shown = max - 3
  return `${text.slice(0, Math.ceil(shown / 2))}...${text.slice(-Math.floor(shown / 2))}`
}

/** Who a transfer went to or came from: its verified name, else what the web wallet shows. */
export function counterpartyName({ counterparty, direction }: Of<"transfer">): string {
  if (counterparty.faucet) return copy.counterparty.faucet
  if (counterparty.tag) return fill(copy.counterparty.tag, { tag: counterparty.tag })
  if (direction === "in") return copy.counterparty.unknownSender
  return counterparty.address ? truncateMiddle(counterparty.address, 15) : copy.counterparty.unknown
}

/** The figure without its sign, as a detail sheet shows it. */
export function figure(item: ActivityItem): string {
  if (item.amount) return exactDollars(item.amount.atomic, item.amount.decimals)
  return item.pending ? copy.amount.detecting : copy.amount.unknown
}

/**
 * The figure as a row shows it: signed by where the funds move. A deposit's gross is what reached
 * its address, which the balance may never gain, so it carries no sign.
 */
function signed(item: ActivityItem): string {
  if (!item.amount || (item.kind === "deposit" && item.gross)) return figure(item)
  return `${item.direction === "out" ? "-" : "+"}${figure(item)}`
}

export interface RowView {
  counterparty: string
  amount: string
  status?: Badge
  /** The row's disc. */
  mark: { icon: IconName; tone: ActivityTone }
  /** Whoever the funds moved with, or the item's glyph: what its detail sheet shows over its title. */
  avatar: { name: string } | { icon: IconName }
}

/** The tones whose item still waits on something: its row's disc reads as on its way. */
const WAITING: readonly BadgeTone[] = ["pending", "awaitingClaim", "request"]

/** The row's disc: which way the funds moved, or a link, colored by where they stand. */
function markOf(item: ActivityItem, status: Badge | undefined): RowView["mark"] {
  const icon =
    item.kind === "paylink" || item.kind === "request"
      ? "link"
      : item.direction === "in"
      ? "arrow-down-left"
      : "arrow-up-right"
  if (status?.tone === "failed") return { icon, tone: "failed" }
  if (item.pending || (status && WAITING.includes(status.tone))) return { icon, tone: "pending" }
  return { icon, tone: item.direction === "in" ? "credit" : "debit" }
}

/** What an item's row shows: the redesign's activity row. */
export function rowView(item: ActivityItem): RowView {
  const view = ((): Omit<RowView, "mark"> => {
    switch (item.kind) {
      case "transfer": {
        const counterparty = counterpartyName(item)
        return {
          counterparty,
          amount: signed(item),
          status: transferStatus(item),
          avatar: item.state === "pending" ? { icon: "clock-outline" } : { name: counterparty },
        }
      }
      case "paylink":
        return {
          counterparty: item.title,
          amount: signed(item),
          status: badge(item.label),
          avatar: { icon: "link" },
        }
      case "deposit":
        return {
          counterparty: copy.counterparty.deposit,
          amount: signed(item),
          status: badge(item.label),
          avatar: { icon: "arrow-down-circle" },
        }
      case "request":
        return {
          counterparty: copy.counterparty.requestLink,
          amount: signed(item),
          status: requestStatus(item),
          avatar: { icon: "link" },
        }
    }
  })()
  return { ...view, mark: markOf(item, view.status) }
}

export interface SheetHead {
  title: string
  subtitle?: string
}

/** A detail sheet's title and the line under it, as the web wallet's transaction detail. */
export function sheetHead(item: ActivityItem): SheetHead {
  if (item.kind === "deposit") return { title: copy.counterparty.deposit }
  if (item.kind === "request") return { title: copy.counterparty.requestLink }
  if (item.kind === "paylink" && item.created) {
    return { title: item.state === "success" ? copy.linkTitle.sent : copy.linkTitle.unsettled }
  }
  const out = item.direction === "out"
  // Only a settled transfer reads as done; a pending or failed one keeps the action's name.
  const title =
    item.state === "success"
      ? out
        ? copy.title.sent
        : copy.title.received
      : out
      ? copy.type.send
      : copy.type.receive
  if (item.kind === "paylink") return { title, subtitle: item.title }
  const { tag } = item.counterparty
  return { title, subtitle: tag ? fill(copy.subtitle, { tag }) : counterpartyName(item) }
}

/** A detail sheet's status: a link's or a deposit's own badge, else the transaction's state. */
export function sheetStatus(item: ActivityItem): Badge {
  if (item.kind === "request") return requestStatus(item)
  const own = item.kind === "transfer" ? undefined : badge(item.label)
  if (own) return own
  if (item.kind !== "deposit" && item.state === "failed") return badge(copy.status.failed)!
  if (item.pending) return badge(copy.status.pending)!
  return { label: copy.status.completed, tone: "paid" }
}

/** How long a link can still be claimed, as the web wallet's detail sheet says it. */
export function expiryLabel(untilSec: number | undefined, nowMs: number): string {
  if (untilSec === undefined) return copy.expiry.none
  const days = Math.ceil((untilSec - nowMs / 1000) / 86_400)
  if (days <= 0) return copy.expiry.expired
  return fill(days === 1 ? copy.expiry.day : copy.expiry.days, { days: String(days) })
}
