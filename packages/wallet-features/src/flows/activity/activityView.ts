import {
  FUNDING_STATUS,
  isIncomingRequest,
  worstWithdrawalPhase,
  type Feed,
  type FeedItem,
  type MoveItem,
} from "@obsidion/front-core/headless"
import { isUnsettled, isUnclaimedLink } from "../paylink/unclaimedLink"
import {
  movesAsset,
  movesInvesting,
  NO_INVESTING_ASSETS,
  type InvestingAssets,
} from "../invest/investAsset"

export { isUnclaimedLink }

export type ActivityAccount = "wallet" | "savings" | "investments"
export type ActivityType = "sent" | "received" | "deposits" | "withdrawals" | "moves"
export type ActivityStatus = "completed" | "inProgress" | "failed"
export type ActivityPeriod = "last7" | "last30" | "thisYear"
export type CalendarDay = string
export type ActivityDate = { period: ActivityPeriod } | { from: CalendarDay; to: CalendarDay }

export interface ActivityFilters {
  account?: ActivityAccount
  vault?: string
  paylinks?: true
  asset?: string
  types: readonly ActivityType[]
  statuses: readonly ActivityStatus[]
  date?: ActivityDate
}

export const NO_FILTERS: ActivityFilters = { types: [], statuses: [] }

export function openingFilters(params: Pick<URLSearchParams, "get">): ActivityFilters {
  const account = params.get("account")
  if (account === "wallet" || account === "savings" || account === "investments")
    return { ...NO_FILTERS, account }
  const asset = params.get("asset")
  return asset ? { ...NO_FILTERS, asset } : NO_FILTERS
}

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
  | { account: "main"; items: readonly FeedItem[]; assets?: "pending" | "failed" }
  | { account: "savings"; items: readonly MoveItem[] }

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

export function activityStatus(item: FeedItem): ActivityStatus {
  if (failed(item)) return "failed"
  return item.pending ? "inProgress" : "completed"
}

export function dayStart(day: CalendarDay): number {
  const [y, m, d] = day.split("-").map(Number)
  return new Date(y, m - 1, d).getTime()
}

export function dayOf(ms: number): CalendarDay {
  const date = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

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

export function selectActivity(
  feed: Pick<Feed, "savings">,
  paged: readonly FeedItem[],
  filters: ActivityFilters,
  now: number,
  investing: InvestingAssets = NO_INVESTING_ASSETS,
): ActivityList {
  const bounds = filters.date && dateBounds(filters.date, now)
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
  const { asset: id, account } = filters
  const readsAssets = id !== undefined || account === "wallet" || account === "investments"
  if (readsAssets && investing.status !== "ready")
    return { account: "main", items: [], assets: investing.status }
  const assets = investing.status === "ready" ? investing.assets : []
  const asset = assets.find((a) => a.id === id)
  const shows = (item: FeedItem) =>
    id !== undefined
      ? !!asset && movesAsset(item, asset)
      : account === "wallet"
      ? !movesInvesting(item, assets)
      : account !== "investments" || movesInvesting(item, assets)
  return {
    account: "main",
    items: paged.filter(
      (item) =>
        (filters.paylinks ? isUnclaimedLink(item) : !isUnsettled(item)) &&
        shows(item) &&
        keep(item),
    ),
  }
}

export function selectWalletPreview(
  feed: Pick<Feed, "items" | "hydrated">,
  investing: InvestingAssets,
): FeedItem[] | undefined {
  if (!feed.hydrated || investing.status !== "ready") return undefined
  return feed.items.filter(
    (item) =>
      !isIncomingRequest(item) && !isUnsettled(item) && !movesInvesting(item, investing.assets),
  )
}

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

export type ActiveFilter =
  | { kind: "account"; value: ActivityAccount }
  | { kind: "vault"; value: string }
  | { kind: "paylinks" }
  | { kind: "asset"; value: string }
  | { kind: "type"; value: ActivityType }
  | { kind: "status"; value: ActivityStatus }
  | { kind: "date"; value: ActivityDate }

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

export function withPaylinks(filters: ActivityFilters): ActivityFilters {
  return { ...filters, account: undefined, vault: undefined, paylinks: true }
}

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
