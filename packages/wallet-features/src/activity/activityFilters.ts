/** The Activity page's filters, which the web's page and the app's both apply. */

export type ActivityAccount = "wallet" | "savings" | "investments"
export type ActivityType = "sent" | "received" | "deposits" | "withdrawals" | "moves"
export type ActivityStatus = "completed" | "inProgress" | "failed"
export type ActivityPeriod = "last7" | "last30" | "thisYear"
/** A calendar day, `YYYY-MM-DD`, in the user's time zone. */
export type CalendarDay = string
export type ActivityDate = { period: ActivityPeriod } | { from: CalendarDay; to: CalendarDay }

export interface ActivityFilters {
  /**
   * Unset lists the Wallet's feed, which carries every Savings move and investing asset's activity
   * too. `wallet` leaves out what moves an investing asset, and `investments` keeps only that; an asset
   * filter wins over either.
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

/** What the filters read of an item: when it happened, its Type chip if any, and its status. */
export interface FiledItem {
  ts: number
  type?: ActivityType
  status: ActivityStatus
}

/** Whether an item passes the type, status and date filters. */
export function filterTest(
  { types, statuses, date }: Pick<ActivityFilters, "types" | "statuses" | "date">,
  now: number,
): (item: FiledItem) => boolean {
  const bounds = date && dateBounds(date, now)
  return ({ ts, type, status }) =>
    (types.length === 0 || (type !== undefined && types.includes(type))) &&
    (statuses.length === 0 || statuses.includes(status)) &&
    (!bounds || (ts >= bounds.from && ts <= bounds.to))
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
