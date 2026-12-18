import {
  FUNDING_STATUS,
  worstWithdrawalPhase,
  type Feed,
  type FeedItem,
  type MoveItem,
  type SpotAsset,
} from "@obsidion/front-core/headless"
import { isUnsettled, isUnclaimedLink } from "../paylink/unclaimedLink"
import { movesAsset, movesInvesting } from "../invest/investAsset"

export { isUnclaimedLink }

export type ActivityAccount = "wallet" | "savings"
export type ActivityType = "sent" | "received" | "deposits" | "withdrawals" | "moves"
export type ActivityStatus = "completed" | "inProgress" | "failed"
export type ActivityPeriod = "last7" | "last30" | "thisYear"
/** A calendar day, `YYYY-MM-DD`, in the user's time zone. */
export type CalendarDay = string
export type ActivityDate = { period: ActivityPeriod } | { from: CalendarDay; to: CalendarDay }

export interface ActivityFilters {
  /**
   * Unset lists the Wallet's feed, which carries every Savings move and investing asset's activity
   * too. `wallet` leaves out what moves an investing asset, unless an asset filter names it.
   */
  account?: ActivityAccount
  /** A holding id; applies under Savings only. */
  vault?: string
  /** Only the links the user sent that nobody has claimed yet; applies under the Wallet only. */
  paylinks?: true
  /** An investing asset's id: only what moves it; applies under the Wallet only. */
  asset?: string
  types: readonly ActivityType[]
  statuses: readonly ActivityStatus[]
  date?: ActivityDate
}

export const NO_FILTERS: ActivityFilters = { types: [], statuses: [] }

export const ACTIVITY_TYPES: readonly ActivityType[] = [
  "sent",
  "received",
  "deposits",
  "withdrawals",
  "moves",
]
export const ACTIVITY_STATUSES: readonly ActivityStatus[] = ["completed", "inProgress", "failed"]
export const ACTIVITY_PERIODS: readonly ActivityPeriod[] = ["last7", "last30", "thisYear"]

export type ActivityList =
  /** `unread`: the Wallet filter waits on the investing assets, so it lists nothing yet. */
  | { account: "main"; items: readonly FeedItem[]; unread?: true }
  | { account: "savings"; items: readonly MoveItem[] }

/** Which Type chip an item files under; an unpaid request files under none. */
export function activityType(item: FeedItem): ActivityType | undefined {
  switch (item.kind) {
    case "tx":
      return item.direction === "out" ? "sent" : "received"
    case "link":
      return "sent"
    case "paidLink":
      return "received"
    case "bridgeIn":
      return item.pays ? "sent" : "deposits"
    case "deposit":
    case "registration":
    case "upgrade":
      return "deposits"
    case "withdrawal":
    case "withdrawalGroup":
    case "oldVersionWithdrawal":
      return "withdrawals"
    case "move":
      return "moves"
    case "request":
      return undefined
  }
}

const FAILED_PHASES: ReadonlySet<string> = new Set(["failed", "recoverable", "recovered"])

function failed(item: FeedItem): boolean {
  switch (item.kind) {
    case "tx":
      return item.tx.status === "failed"
    case "link":
      return FUNDING_STATUS[item.funding] === "failed"
    case "move":
      return item.state.kind === "failed"
    case "withdrawal":
    case "deposit":
      return FAILED_PHASES.has(item.record.phase)
    case "withdrawalGroup":
      return item.unsent || FAILED_PHASES.has(worstWithdrawalPhase(item.group))
    case "oldVersionWithdrawal":
      return item.record.phase === "failed"
    case "bridgeIn":
      return ["failed", "expired", "refunded"].includes(item.record.status)
    default:
      return false
  }
}

/** Whether an item finished, still runs, or failed. */
export function activityStatus(item: FeedItem): ActivityStatus {
  if (failed(item)) return "failed"
  return item.pending ? "inProgress" : "completed"
}

/** Local midnight of a calendar day. */
export function dayStart(day: CalendarDay): number {
  const [y, m, d] = day.split("-").map(Number)
  return new Date(y, m - 1, d).getTime()
}

/** The calendar day a time falls on, in the user's time zone. */
export function dayOf(ms: number): CalendarDay {
  const date = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** The times a date filter keeps, both ends inclusive. A custom range takes whole days. */
export function dateBounds(date: ActivityDate, now: number): { from: number; to: number } {
  if ("from" in date) {
    const [y, m, d] = date.to.split("-").map(Number)
    return { from: dayStart(date.from), to: new Date(y, m - 1, d + 1).getTime() - 1 }
  }
  const today = new Date(now)
  if (date.period === "thisYear")
    return { from: new Date(today.getFullYear(), 0, 1).getTime(), to: Infinity }
  const back = date.period === "last7" ? 6 : 29
  return {
    from: new Date(today.getFullYear(), today.getMonth(), today.getDate() - back).getTime(),
    to: Infinity,
  }
}

/**
 * What the Activity page lists under its filters. Main's feed drops requests and paylinks until
 * they settle: the Requests and Paylinks pages hold the open ones. `paged`: Main's items as far
 * as the rows read so far reach.
 */
export function selectActivity(
  feed: Pick<Feed, "savings">,
  paged: readonly FeedItem[],
  filters: ActivityFilters,
  now: number,
  /**
   * The investing assets, undefined until read. An asset filter keeps nothing until they are, and
   * the Wallet filter is unread until they are.
   */
  assets?: readonly Pick<SpotAsset, "id" | "held">[],
): ActivityList {
  const bounds = filters.date && dateBounds(filters.date, now)
  const asset =
    filters.asset === undefined ? undefined : assets?.find((a) => a.id === filters.asset)
  const keep = (item: FeedItem) => {
    const type = activityType(item)
    if (filters.types.length > 0 && (!type || !filters.types.includes(type))) return false
    if (filters.statuses.length > 0 && !filters.statuses.includes(activityStatus(item)))
      return false
    return !bounds || (item.ts >= bounds.from && item.ts <= bounds.to)
  }
  if (filters.account === "savings") {
    const { vault } = filters
    return {
      account: "savings",
      items: feed.savings.items.filter(
        (item) =>
          (vault === undefined ||
            item.move.holdingId === vault ||
            item.move.intoHoldingId === vault) &&
          keep(item),
      ),
    }
  }
  const wallet = filters.account === "wallet" && filters.asset === undefined
  if (wallet && !assets) return { account: "main", items: [], unread: true }
  return {
    account: "main",
    items: paged.filter(
      (item) =>
        (filters.paylinks ? isUnclaimedLink(item) : !isUnsettled(item)) &&
        (filters.asset === undefined
          ? !wallet || !movesInvesting(item, assets ?? [])
          : !!asset && movesAsset(item, asset)) &&
        keep(item),
    ),
  }
}

/**
 * What the Wallet page lists of Main's `items`: all but what moves an investing asset, which that
 * asset's page lists. Undefined until the assets are read.
 */
export const selectWalletItems = (
  items: readonly FeedItem[],
  assets: readonly Pick<SpotAsset, "held">[] | undefined,
): FeedItem[] | undefined => assets && items.filter((item) => !movesInvesting(item, assets))

/** Items under the day each falls on, newest day first, in the order given. */
export function groupByDay<T extends { ts: number }>(
  items: readonly T[],
): { day: CalendarDay; items: T[] }[] {
  const groups: { day: CalendarDay; items: T[] }[] = []
  for (const item of items) {
    const day = dayOf(item.ts)
    const last = groups.at(-1)
    if (last?.day === day) last.items.push(item)
    else groups.push({ day, items: [item] })
  }
  return groups
}

/** One applied filter, as its removable chip names it. */
export type ActiveFilter =
  | { kind: "account"; value: ActivityAccount }
  | { kind: "vault"; value: string }
  | { kind: "paylinks" }
  | { kind: "asset"; value: string }
  | { kind: "type"; value: ActivityType }
  | { kind: "status"; value: ActivityStatus }
  | { kind: "date"; value: ActivityDate }

/** The applied filters in the panel's order; their count is the Filters button's. */
export function activeFilters(filters: ActivityFilters): ActiveFilter[] {
  return [
    ...(filters.account ? [{ kind: "account" as const, value: filters.account }] : []),
    ...(filters.account === "savings" && filters.vault !== undefined
      ? [{ kind: "vault" as const, value: filters.vault }]
      : []),
    ...(filters.account !== "savings" && filters.paylinks ? [{ kind: "paylinks" as const }] : []),
    ...(filters.account !== "savings" && filters.asset !== undefined
      ? [{ kind: "asset" as const, value: filters.asset }]
      : []),
    ...filters.types.map((value) => ({ kind: "type" as const, value })),
    ...filters.statuses.map((value) => ({ kind: "status" as const, value })),
    ...(filters.date ? [{ kind: "date" as const, value: filters.date }] : []),
  ]
}

/** The filters with only the unclaimed links on: the Wallet's feed, other filters kept. */
export function withPaylinks(filters: ActivityFilters): ActivityFilters {
  return { ...filters, account: undefined, vault: undefined, paylinks: true }
}

/** The filters without one applied filter. Leaving Savings drops its vault. */
export function removeFilter(filters: ActivityFilters, active: ActiveFilter): ActivityFilters {
  switch (active.kind) {
    case "account":
      return { ...filters, account: undefined, vault: undefined }
    case "vault":
      return { ...filters, vault: undefined }
    case "paylinks":
      return { ...filters, paylinks: undefined }
    case "asset":
      return { ...filters, asset: undefined }
    case "type":
      return { ...filters, types: filters.types.filter((t) => t !== active.value) }
    case "status":
      return { ...filters, statuses: filters.statuses.filter((s) => s !== active.value) }
    case "date":
      return { ...filters, date: undefined }
  }
}
