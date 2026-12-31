import {
  FUNDING_STATUS,
  isIncomingRequest,
  worstWithdrawalPhase,
  type Feed,
  type FeedItem,
  type MoveItem,
} from "@obsidion/front-core/headless"
import {
  dayOf,
  filterTest,
  NO_FILTERS,
  type ActivityFilters,
  type ActivityStatus,
  type ActivityType,
  type CalendarDay,
} from "../../activity/activityFilters"
import { isUnsettled, isUnclaimedLink } from "../paylink/unclaimedLink"
import {
  movesAsset,
  movesInvesting,
  NO_INVESTING_ASSETS,
  type InvestingAssets,
} from "../invest/investAsset"

export { isUnclaimedLink }

/**
 * The filters Activity opens with from its link: `?account=wallet`, `?account=savings` or
 * `?account=investments` for an account's "View all", `?asset=` for an investing asset's.
 */
export function openingFilters(params: Pick<URLSearchParams, "get">): ActivityFilters {
  const account = params.get("account")
  if (account === "wallet" || account === "savings" || account === "investments")
    return { ...NO_FILTERS, account }
  const asset = params.get("asset")
  return asset ? { ...NO_FILTERS, asset } : NO_FILTERS
}

export type ActivityList =
  /**
   * `assets`: the asset, Wallet or Investments filter waits on the investing assets' read, `pending` or
   * `failed`, and lists nothing. A failed read is read again, so both wait the same way.
   */
  | { account: "main"; items: readonly FeedItem[]; assets?: "pending" | "failed" }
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
  /** Every investing asset the wallet knows, which the asset and Wallet filters read. */
  investing: InvestingAssets = NO_INVESTING_ASSETS,
): ActivityList {
  const passes = filterTest(filters, now)
  const keep = (item: FeedItem) =>
    passes({ ts: item.ts, type: activityType(item), status: activityStatus(item) })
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

/**
 * What the Wallet page previews of Main's feed: its settled items but what moves an investing
 * asset, which Investments lists. Undefined while the feed or the assets are unread, so an investing
 * asset's row never shows on Wallet and then leaves.
 */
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

/** The filters with only the unclaimed links on: the Wallet's feed, other filters kept. */
export function withPaylinks(filters: ActivityFilters): ActivityFilters {
  return { ...filters, account: undefined, vault: undefined, paylinks: true }
}
