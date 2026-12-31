import type {
  ActivityItem,
  EngineActivity,
  EngineSavingsLine,
  SavingsMoveState,
} from "@obsidion/mobile-engine/protocol"
import type { ActivityTone, BadgeTone, IconName } from "@obsidion/mobile-ds"
import { signed } from "../amount/amount.ts"
import { fill } from "../fill/fill.ts"
import { dayLabel, rowTime } from "../time/time.ts"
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

/**
 * The Activity page's filters. An unpaid request moves no funds, so it is neither way, nor is a
 * split, which folds its unpaid share requests. Pending also holds the open paylinks. Failed is a
 * row drawn as failed, such as an expired paylink or a deposit that needs recovery, or a
 * transaction that failed, such as a withdrawal whose money came back.
 */
export function matches(item: ActivityItem, filter: ActivityFilter): boolean {
  const unpaid = (item.kind === "request" && !item.paid) || item.kind === "split"
  if (filter === "Sent") return item.direction === "out" && !unpaid
  if (filter === "Received") return item.direction === "in" && !unpaid
  if (filter === "Pending") return item.pending || openPaylink(item)
  if (filter === "Failed")
    return rowView(item).status?.tone === "failed" || ("state" in item && item.state === "failed")
  if (filter === "Savings") return item.kind === "savingsMove"
  return true
}

/**
 * Whether `item` is a request link this account made that is still open, with no payment to it seen
 * yet, so the account can cancel it.
 */
export function openRequestLink(item: ActivityItem): boolean {
  return item.kind === "request" && item.link && !item.paid && !item.detected
}

/**
 * Whether `item` is a paylink this account made that is still open: whoever holds its link can
 * claim it, or the account can take it back.
 */
export function openPaylink(item: ActivityItem): boolean {
  return (
    item.kind === "paylink" &&
    item.created &&
    item.state !== "failed" &&
    (item.url !== undefined || item.cancellable === true)
  )
}

/**
 * The Activity page's first `limit` rows for `filter`, under their labels: by day, except that
 * Pending lists the open paylinks first, in a group of their own.
 */
export function activityGroups(
  items: readonly ActivityItem[],
  filter: ActivityFilter,
  limit: number,
  now: number,
): [string, ActivityItem[]][] {
  const shown = items.filter((item) => matches(item, filter))
  if (filter !== "Pending") return groupByDay(shown.slice(0, limit), now)
  const open = shown.filter(openPaylink).slice(0, limit)
  const rest = shown.filter((item) => !openPaylink(item)).slice(0, limit - open.length)
  const first: [string, ActivityItem[]][] = open.length > 0 ? [[copy.openPaylinks, open]] : []
  return [...first, ...groupByDay(rest, now)]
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
  "Bridging": "pending",
  "Moving to Savings": "pending",
  "Moving to Main Account": "pending",
  "Switching": "pending",
  "Delayed": "pending",
  "Swapping": "pending",
  "Awaiting funds": "pending",
  "Receiving": "pending",
  "Arriving": "pending",
  "In progress": "pending",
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
 * What a move moved, as a sentence names it: what left the wallet, or for a move out what left
 * Savings, once its vault is priced. Until then, what reaches the wallet.
 */
export function moveFigure(item: Of<"savingsMove">): string {
  const own = item.savings.amount.replace(/^[+-]/, "")
  return item.move === "in" || !own.startsWith("$") ? figure(item) : own
}

/**
 * The figure with the sign of the way the item's money moves the balance, as its row and sheet show
 * it: a pending, failed or cancelled item and an unpaid request keep it (Théo, 2026-12-04). A switch
 * between two vaults moves nothing in or out of the balance, so it keeps the page's unsigned figure.
 */
export const signedFigure = (item: ActivityItem): string =>
  item.kind === "savingsMove" && item.move === "switch"
    ? item.amount
    : signed(item.amount, item.direction)

export interface RowView {
  counterparty: string
  amount: string
  status?: Badge
  /** The row's disc, and the glyph on its corner where the item's state draws its own. */
  mark: { icon: IconName; tone: ActivityTone; badge?: IconName }
  /** The figure is struck out: its money never moved. Absent, a failed item's is. */
  struck?: boolean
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

/** A Savings move's state that draws its own glyph on the disc's corner, as Paper's frames do. */
const MOVE_BADGES: Partial<Record<SavingsMoveState, IconName>> = {
  delayed: "clock",
  stranded: "alert",
}

/**
 * A Savings move's row, past the web's badges: a landed move reads Moved, and one that needs recovery
 * keeps its figure whole, since its money left.
 */
function moveView(item: Of<"savingsMove">, mark: RowView["mark"]): Omit<RowView, "counterparty"> {
  const status = badge(item.label) ?? (item.state === "done" ? moved : undefined)
  const glyph = MOVE_BADGES[item.state]
  return {
    amount: signedFigure(item),
    status,
    mark: glyph ? { ...mark, badge: glyph } : mark,
    ...(item.state === "stranded" && { struck: false }),
    avatar: { icon: mark.icon },
  }
}

/** A landed move's word, Paper's: the web's row shows none. */
const moved: Badge = { label: copy.moved, tone: "paid" }

/**
 * A move's row on the Savings page: its title and figure from Savings' side, and its disc pointing
 * the way its money moves Savings.
 */
export function savingsRowView(item: Of<"savingsMove">): RowView {
  const { mark } = rowView(item)
  const into = item.move === "in"
  const view = moveView(item, {
    ...mark,
    ...(item.move !== "switch" && { icon: into ? "arrow-down-left" : "arrow-up-right" }),
    ...((mark.tone === "credit" || mark.tone === "debit") && {
      tone: into ? "credit" : "debit",
    }),
  })
  return { ...view, counterparty: item.savings.title, amount: item.savings.amount }
}

/** The line under a row's name, after its status: a moving move's time left, else when it happened. */
export const rowWhen = (item: ActivityItem, now: number): string =>
  (item.kind === "savingsMove" && item.state === "moving" && item.eta) || rowTime(item.ts, now)

/** The badge of a deposit that registered the account's @tag, while no state of its own shows. */
const registered: Badge = { label: copy.registration, tone: "paid" }

/** What an item's row shows: the redesign's activity row, in the web wallet's words. */
export function rowView(item: ActivityItem): RowView {
  const counterparty = item.title
  const amount = signedFigure(item)
  const view = ((): Omit<RowView, "mark"> & Partial<Pick<RowView, "mark">> => {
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
      case "withdrawal":
        return {
          counterparty,
          amount,
          status: badge(item.label),
          // A withdrawal waiting for recovery burned its funds already, so its figure stays whole.
          ...(item.label === "Needs recovery" && { struck: false }),
          avatar: { icon: "wallet" },
        }
      case "savingsMove":
        return { counterparty, ...moveView(item, markOf(item, badge(item.label))) }
      case "split":
        // The web's `SplitRow`: a request link's row, its figure unsigned and in no credit tone.
        return {
          counterparty,
          amount: item.amount,
          mark: { icon: "link", tone: "debit" },
          avatar: { icon: "link" },
        }
    }
  })()
  return { mark: markOf(item, view.status), ...view }
}

export interface SheetHead {
  title: string
  subtitle?: string
}

/**
 * A detail sheet's title and the line under it, as the web wallet's transaction detail. A move
 * between the wallet and Savings names its vault from `vaults`, Savings' lines.
 */
export function sheetHead(
  item: ActivityItem,
  vaults: readonly EngineSavingsLine[] = [],
): SheetHead {
  if (item.kind === "deposit" && item.tag) return { title: item.title, subtitle: copy.registration }
  if (item.kind === "savingsMove") {
    const vault = item.move !== "switch" && vaults.find((line) => line.id === item.vault)?.name
    const route = item.move === "in" ? copy.route.in : copy.route.out
    return { title: item.title, ...(vault && { subtitle: fill(route, { vault }) }) }
  }
  if (item.kind === "deposit" || item.kind === "request" || item.kind === "split")
    return { title: item.title }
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
