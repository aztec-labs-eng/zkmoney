import type { ActivityItem, EngineActivity } from "@obsidion/mobile-engine/protocol"
import type { ActivityTone, BadgeTone, IconName } from "@obsidion/mobile-ds"
import { signed, type Effect } from "../amount/amount.ts"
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
  "Releasing": "pending",
  "Swapping": "pending",
  "Awaiting funds": "pending",
  "Receiving": "pending",
  "Crediting": "pending",
  "Cancelling": "pending",
  "Reclaiming": "pending",
  "Migrated": "pending",
  "Unclaimed": "awaitingClaim",
  "Claimed": "paid",
  "Paid": "paid",
}

const badge = (label: string | undefined): Badge | undefined => {
  const tone = label === undefined ? undefined : TONES[label]
  return tone && label ? { label, tone } : undefined
}

/** A request's badge, colored by its fields: paid, its payment seen, or still owed. */
const requestStatus = ({ label, paid, detected }: Of<"request">): Badge | undefined =>
  label === undefined
    ? undefined
    : { label, tone: paid ? "paid" : detected ? "pending" : "request" }

/** A transfer's word on its row: where its funds stand, from the account's side. */
function transferStatus({ state, direction }: Of<"transfer">): Badge {
  const out = direction === "out"
  if (state === "failed") return { label: copy.status.failed, tone: "failed" }
  if (state === "pending") {
    return { label: out ? copy.status.sending : copy.status.receiving, tone: "pending" }
  }
  return { label: out ? copy.title.sent : copy.title.received, tone: "paid" }
}

/** The figure without its sign, as a sentence names it and as the web shares a link's. */
export const figure = (item: ActivityItem): string => item.amount.replace(/^[+-]/, "")

/**
 * What an item does to the balance: a payment out takes from it and one in adds to it, while it goes
 * and once it landed. One that failed, or whose money came back, moved nothing, and nor does a
 * request until it is paid. A deposit adds once the page signs its net, which is then on its way to
 * the balance; the gross it shows before then may never arrive, as the web's row says.
 */
function effectOf(item: ActivityItem): Effect {
  if (item.kind === "request") return item.paid ? "credit" : "none"
  if (item.kind === "deposit") return item.amount.startsWith("+") ? "credit" : "none"
  const failed = "state" in item && item.state === "failed"
  const tone = badge(item.label)?.tone
  if (failed || tone === "failed" || tone === "cancelled") return "none"
  return item.direction === "in" ? "credit" : "debit"
}

/** The figure with the sign of what the item does to the balance, as its row and sheet show it. */
export const signedFigure = (item: ActivityItem): string => signed(item.amount, effectOf(item))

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

/** The row's disc: which way the funds moved or would move, or a link, colored by where they stand. */
function markOf(item: ActivityItem, status: Badge | undefined): RowView["mark"] {
  const icon =
    item.kind === "paylink" || (item.kind === "request" && item.link)
      ? "link"
      : item.direction === "in"
      ? "arrow-down-left"
      : "arrow-up-right"
  if (status?.tone === "failed") return { icon, tone: "failed" }
  if (item.pending || (status && WAITING.includes(status.tone))) return { icon, tone: "pending" }
  return { icon, tone: item.direction === "in" ? "credit" : "debit" }
}

/** The badge of a deposit that registered the account's @tag, while no state of its own shows. */
const registered: Badge = { label: copy.registration, tone: "paid" }

/** What an item's row shows: the redesign's activity row, in the web wallet's words. */
export function rowView(item: ActivityItem): RowView {
  const counterparty = item.title
  const amount = signedFigure(item)
  const view = ((): Omit<RowView, "mark"> => {
    switch (item.kind) {
      case "transfer":
        return {
          counterparty,
          amount,
          status: transferStatus(item),
          avatar: item.state === "pending" ? { icon: "clock-outline" } : { name: counterparty },
        }
      case "paylink":
        return { counterparty, amount, status: badge(item.label), avatar: { icon: "link" } }
      case "request":
        return {
          counterparty,
          amount,
          status: requestStatus(item),
          avatar: item.link ? { icon: "link" } : { name: counterparty },
        }
      case "deposit":
        return {
          counterparty,
          amount,
          status: badge(item.label) ?? (item.tag ? registered : undefined),
          avatar: { icon: "arrow-down-circle" },
        }
      case "tagPurchase":
        return {
          counterparty,
          amount,
          status: { label: fill(copy.tag, { tag: item.tag }), tone: "paid" },
          avatar: { icon: "at" },
        }
      case "withdrawal":
        return { counterparty, amount, status: badge(item.label), avatar: { icon: "wallet" } }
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
  if (item.kind === "deposit" && item.tag) return { title: item.title, subtitle: copy.registration }
  if (item.kind === "tagPurchase")
    return { title: item.title, subtitle: fill(copy.subtitle, { tag: item.tag }) }
  if (item.kind === "deposit" || item.kind === "request") return { title: item.title }
  if (item.kind === "withdrawal")
    return {
      title: item.state === "success" ? copy.title.sent : copy.type.send,
      subtitle: item.title,
    }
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
  return { title, subtitle: tag ? fill(copy.subtitle, { tag }) : item.title }
}

/** A detail sheet's status: a link's or a deposit's own badge, else the transaction's state. */
export function sheetStatus(item: ActivityItem): Badge {
  const own =
    item.kind === "transfer"
      ? undefined
      : item.kind === "request"
      ? requestStatus(item)
      : badge(item.label)
  if (own) return own
  if ((item.kind === "transfer" || item.kind === "paylink") && item.state === "failed")
    return badge(copy.status.failed)!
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

/**
 * How long before Wallet started watching a transfer's block may be dated and still count as money
 * arriving: a block carries its slot's start time, and the phone's clock may differ from the chain's.
 */
export const ARRIVAL_SLACK_MS = 120_000

/**
 * Money received while Wallet shows. `seen` holds the incoming transfers the page listed, by their
 * transaction, from its first complete read on, so what that read lists plays nothing. `batches`
 * counts the reads that listed new ones: each batch plays once.
 */
export interface Arrivals {
  seen?: ReadonlySet<string>
  batches: number
}

/**
 * Tells, for each app state the phone reports from `current` on, whether the app just came back from
 * the background, so Wallet watches from then. iOS can come back through inactive, and an inactive
 * spell with no background, such as a Face ID prompt or Control Center, is no return.
 */
export function returnsFromBackground(current: string | null | undefined) {
  let away = current === "background"
  return (state: string) => {
    if (state === "background") away = true
    if (state !== "active" || !away) return false
    away = false
    return true
  }
}

/**
 * The arrivals once the page lists `activity`, for a Wallet that started watching at `since`: its
 * launch, or the app's last return to the front. A transfer whose block is older than that arrived
 * while nobody looked, such as one the first scan after a launch files, so it plays nothing. A read
 * that is not complete, such as a scan rebuilding history, plays nothing either, and the next
 * complete read starts over. Returns `arrivals` itself when nothing changed.
 */
export function arrivalsAfter(
  arrivals: Arrivals,
  activity: EngineActivity | undefined,
  since: number,
): Arrivals {
  if (!activity?.complete) return arrivals.seen ? { batches: arrivals.batches } : arrivals
  const received = activity.items.flatMap((item) =>
    item.kind === "transfer" && item.direction === "in" && item.state === "success"
      ? [{ key: item.tx?.hash ?? item.id, ts: item.ts }]
      : [],
  )
  const { seen, batches } = arrivals
  if (!seen) return { seen: new Set(received.map(({ key }) => key)), batches }
  const fresh = received.filter(({ key }) => !seen.has(key))
  if (!fresh.length) return arrivals
  return {
    seen: new Set([...seen, ...fresh.map(({ key }) => key)]),
    batches: fresh.some(({ ts }) => ts >= since - ARRIVAL_SLACK_MS) ? batches + 1 : batches,
  }
}
