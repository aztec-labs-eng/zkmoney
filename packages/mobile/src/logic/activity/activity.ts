import type {
  ActivityEntry,
  ActivityItem,
  ActivityRowWords,
  EngineActivity,
  EngineSavingsLine,
  FiledAs,
} from "@obsidion/mobile-engine/protocol"
import type { ActivityFilters } from "@obsidion/wallet-features/activity/activityFilters"
import type { ActivityRowProps, BadgeTone, IconName } from "@obsidion/mobile-ds"
import { signed } from "../amount/amount.ts"
import { fill } from "../fill/fill.ts"
import { clock, dayLabel, rowDate } from "../time/time.ts"
import { copy } from "./activity.copy.ts"

type Of<K extends ActivityItem["kind"]> = Extract<ActivityItem, { kind: K }>

/** Newest-first items under their day's label, as the Activity page groups them. */
export function groupByDay<T extends ActivityItem>(
  items: readonly T[],
  now: number,
): [string, T[]][] {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const label = dayLabel(item.ts, now)
    groups.set(label, [...(groups.get(label) ?? []), item])
  }
  return [...groups]
}

/** The items Activity and Wallet list: those that settled, since Requests and Paylinks hold the rest. */
export const settledItems = (activity: EngineActivity | undefined): ActivityEntry[] =>
  (activity?.items ?? []).filter(({ listedOn }) => listedOn === undefined)

/** What one of those two pages lists of the account's own, newest first, until each item settles. */
export const openItems = (
  activity: EngineActivity | undefined,
  page: "requests" | "paylinks",
): ActivityEntry[] => (activity?.items ?? []).filter(({ listedOn }) => listedOn === page)

/** The state words the search finds an item by. */
export type ItemState = "sent" | "received" | "pending" | "failed"

/**
 * Whether the search finds `item` by a state's word. An unpaid request moves no funds, so it is
 * neither sent nor received, nor is a split, which folds its unpaid share requests. Failed is an item
 * badged as failed, such as an expired paylink or a deposit that needs recovery, or a transaction
 * that failed, such as a withdrawal whose money came back.
 */
export function matches(item: ActivityItem, state: ItemState): boolean {
  const unpaid = (item.kind === "request" && !item.paid) || item.kind === "split"
  if (state === "sent") return item.direction === "out" && !unpaid
  if (state === "received") return item.direction === "in" && !unpaid
  if (state === "pending") return item.pending
  return sheetStatus(item).tone === "failed" || ("state" in item && item.state === "failed")
}

/** Whether an item passes the type, status and date filters, as wallet-features' `filterTest`. */
export type FilterTest = (item: FiledAs & Pick<ActivityEntry, "ts">) => boolean

/**
 * The settled items the Activity page lists under its filters, as the web's `selectActivity`.
 * Undefined while the Wallet or Investments filter waits for the investing assets, which alone tell
 * their items apart.
 */
export function filteredItems(
  activity: EngineActivity,
  { account, vault }: Pick<ActivityFilters, "account" | "vault">,
  passes: FilterTest,
): ActivityEntry[] | undefined {
  if (activity.investing && (account === "wallet" || account === "investments")) return undefined
  return settledItems(activity).filter(({ ts, filed }) => {
    const inAccount =
      account === "savings"
        ? filed.vaults !== undefined && (vault === undefined || filed.vaults.includes(vault))
        : account === undefined || !!filed.invests === (account === "investments")
    return inAccount && passes({ ...filed, ts })
  })
}

/**
 * Whether `item` is a request link this account made that is still open, with no payment to it seen
 * yet, so the account can cancel it.
 */
export function openRequestLink(item: ActivityItem): boolean {
  return item.kind === "request" && item.link && !item.paid && !item.detected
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
 * The figure with the sign of the way the item's money moves the balance, as its sheet shows it: a
 * pending, failed or cancelled item and an unpaid request keep it (Théo, 2026-12-04). A switch
 * between two vaults moves nothing in or out of the balance, so it keeps the page's unsigned figure.
 */
export const signedFigure = (item: ActivityItem): string =>
  item.kind === "savingsMove" && item.move === "switch"
    ? item.amount
    : signed(item.amount, item.direction)

/** Whoever the funds moved with, or the item's glyph: what its detail sheet shows over its title. */
export function itemMark(item: ActivityItem): { name: string } | { icon: IconName } {
  switch (item.kind) {
    case "transfer":
      return item.state === "pending" ? { icon: "clock-outline" } : { name: item.title }
    case "request":
      return item.link ? { icon: "link" } : { name: item.title }
    case "paylink":
    case "split":
      return { icon: "link" }
    case "deposit":
      return { icon: "arrow-down-circle" }
    case "withdrawal":
      return { icon: "wallet" }
    case "savingsMove":
      return { icon: item.direction === "in" ? "arrow-down-left" : "arrow-up-right" }
  }
}

/**
 * An item's row, as the page words it and the web wallet's Activity draws it. Its time is the hour
 * alone under its day's label, and carries the day where rows are `dated`, as in a list of no days.
 */
export function rowView(
  { ts }: Pick<ActivityItem, "ts">,
  { title, lead, timed, amount, tone, icon, coin, person, badge: mark }: ActivityRowWords,
  now: number,
  dated: boolean,
): Omit<ActivityRowProps, "actions" | "onPress" | "accessibilityLabel"> {
  return {
    counterparty: title,
    detail: lead,
    timestamp: !timed ? "" : dated ? rowDate(ts, now) : clock(ts),
    amount,
    tone,
    icon,
    ...(coin && { coin }),
    ...(person && { person }),
    ...(mark && { badge: mark }),
  }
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
