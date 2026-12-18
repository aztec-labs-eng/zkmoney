import { parseUnits } from "viem"
import type {
  ArrivalGrid,
  AssetPrice,
  Feed,
  FeedItem,
  InvestLine,
} from "@obsidion/front-core/headless"
import { assetFigure } from "../../format"
import { arrivalAhead, depositUnits, movesAsset, rescale, selectPagedAssets } from "./investAsset"
import { unitsUsd } from "./investView"

/** The fewest and most decimals an activity amount shows. */
const PLACES = { min: 2, max: 4 }

/** U+2212, the minus sign an amount that leaves shows. */
const MINUS = "\u2212"

/** One row of an investing asset's activity, as its page lists it. */
export interface AssetActivityRow {
  item: FeedItem
  kind: "deposit" | "withdraw"
  /**
   * `pending` while it runs, `done` once it landed, `failed` once it stopped. `recovered`: a deposit
   * whose money went back to Ethereum.
   */
  status: "pending" | "done" | "failed" | "recovered"
  /** The feed item's time, ms epoch. */
  ts: number
  /**
   * While a deposit runs: when it should arrive, ms epoch, or undefined to say only that it is
   * coming. Absent once it ends, and on a withdrawal.
   */
  arriving?: { at: number | undefined }
  /**
   * `+` for a deposit, U+2212 for a withdrawal. A recovered deposit is unsigned, as Activity shows
   * it: its money never came in.
   */
  sign: "+" | typeof MINUS | ""
  /** What it moves, at two to four decimals, floored, with its symbol: `0.50 ETH`, `<0.0001 ETH`. */
  figure: string
  /** The amount's worth in dollars; undefined while the price is unread. */
  usd: string | undefined
}

/** Where `item` stands, and what it moves of the asset; undefined for an item of another kind. */
function rowOf(
  item: FeedItem,
  decimals: number,
): (Pick<AssetActivityRow, "kind" | "status"> & { units: bigint; since: number }) | undefined {
  if (item.kind === "deposit") {
    const { record } = item
    return {
      kind: "deposit",
      status:
        record.phase === "failed" || record.phase === "recoverable"
          ? "failed"
          : record.phase === "recovered"
          ? "recovered"
          : item.pending
          ? "pending"
          : "done",
      units: depositUnits(record, decimals),
      since: record.startTime,
    }
  }
  if (item.kind === "withdrawal") {
    const { record } = item
    return {
      kind: "withdraw",
      status: record.phase === "failed" ? "failed" : item.pending ? "pending" : "done",
      units: rescale(
        record.rawAmount === undefined
          ? parseUnits(record.amount, record.tokenDecimals)
          : BigInt(record.rawAmount),
        record.tokenDecimals,
        decimals,
      ),
      since: record.startTime,
    }
  }
  return undefined
}

/**
 * An investing asset's activity rows from the feed `items` that move it, those still running first,
 * then the newest; at most `limit`.
 */
export function selectAssetActivity({
  items,
  asset,
  price,
  grid,
  now,
  limit,
}: {
  items: readonly FeedItem[]
  asset: { decimals: number; symbol: string }
  price: Pick<AssetPrice, "usd"> | undefined
  grid: ArrivalGrid | undefined
  now: number
  limit: number
}): AssetActivityRow[] {
  const rows = items.flatMap((item): AssetActivityRow[] => {
    const row = rowOf(item, asset.decimals)
    if (!row) return []
    const { kind, status, units, since } = row
    return [
      {
        item,
        kind,
        status,
        ts: item.ts,
        ...(status === "pending" && kind === "deposit"
          ? { arriving: { at: arrivalAhead(grid, since, now) } }
          : {}),
        sign: status === "recovered" ? "" : kind === "deposit" ? "+" : MINUS,
        figure: assetFigure(units, asset.decimals, asset.symbol, PLACES),
        usd: unitsUsd(units, asset.decimals, price),
      },
    ]
  })
  return rows.sort(runningThenNewest).slice(0, limit)
}

const running = (row: AssetActivityRow) => (row.status === "pending" ? 0 : 1)
const runningThenNewest = (a: AssetActivityRow, b: AssetActivityRow) =>
  running(a) - running(b) || b.ts - a.ts

/**
 * The Investments overview's activity rows: what moves each asset with a page, those still running
 * first, then the newest; at most `limit`. Undefined while the feed or the assets are unread. None
 * once the assets' read failed: the overview's asset list reports it.
 */
export function selectInvestPreview({
  feed,
  invest,
  symbolOf,
  grid,
  now,
  limit,
}: {
  feed: Pick<Feed, "items" | "hydrated">
  invest: InvestLine
  /** The symbol an asset's amounts show. */
  symbolOf: (id: string) => string
  grid: ArrivalGrid | undefined
  now: number
  limit: number
}): AssetActivityRow[] | undefined {
  const paged = selectPagedAssets(invest)
  if (!feed.hydrated || paged.status === "pending") return undefined
  if (paged.status === "failed") return []
  return invest.lines
    .flatMap(({ asset, price }) =>
      selectAssetActivity({
        items: feed.items.filter((item) => movesAsset(item, asset)),
        asset: { decimals: asset.decimals, symbol: symbolOf(asset.id) },
        price,
        grid,
        now,
        limit,
      }),
    )
    .sort(runningThenNewest)
    .slice(0, limit)
}
