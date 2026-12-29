import { parseUnits } from "viem"
import type {
  ArrivalGrid,
  AssetPrice,
  Feed,
  FeedItem,
  QueryState,
  SpotAsset,
  SpotPriceRead,
} from "@obsidion/front-core/headless"
import { assetFigure } from "../../format"
import { arrivalAhead, depositUnits, movesAsset, rescale } from "./investAsset"
import { bridgeInNet, depositNet, type ArrivingNet } from "../deposit/arrivingNet"
import { unitsUsd } from "../token/unitsUsd"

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
  /** The amount's worth in dollars; undefined while the price is unread, or while `unpriced`. */
  usd: string | undefined
  /**
   * A deposit on its way with no fee stored yet: `figure` is its gross, which is not what lands, so
   * it shows unsigned, with no worth and no arrival time.
   */
  unpriced?: true
}

/** Where `item` stands, and what it moves of the asset; undefined for an item of another kind. */
function rowOf(
  item: FeedItem,
  decimals: number,
):
  | (Pick<AssetActivityRow, "kind" | "status" | "unpriced"> & {
      units: bigint
      since: number | undefined
    })
  | undefined {
  // A deposit on its way counts its net, its gross where its sweep swaps it or no fee is stored yet.
  const net = (live: ArrivingNet | undefined, gross: bigint, from: number) => ({
    units: rescale(typeof live === "bigint" ? live : gross, from, decimals),
    ...(live === "unknown" && { unpriced: true as const }),
  })
  if (item.kind === "deposit") {
    const { record } = item
    const amount = item.pending
      ? net(
          item.bridgeIn ? bridgeInNet(item.bridgeIn, record) : depositNet(record),
          BigInt(record.amountAtomic),
          record.tokenDecimals ?? decimals,
        )
      : { units: depositUnits(record, decimals) }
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
      ...amount,
      since: record.startTime,
    }
  }
  // A bridge-in on its way: once funded, its deposit's row carries it. Its deposit address is not
  // funded yet, so nothing times its arrival.
  if (item.kind === "bridgeIn") {
    const { record } = item
    const failed = record.status !== "pending" && record.status !== "filled"
    const amount = failed
      ? { units: rescale(BigInt(record.outputAmount), record.outputDecimals, decimals) }
      : net(bridgeInNet(record, undefined), BigInt(record.outputAmount), record.outputDecimals)
    return {
      kind: "deposit",
      status: failed ? "failed" : item.pending ? "pending" : "done",
      ...amount,
      since: undefined,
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
    const { kind, status, units, since, unpriced } = row
    return [
      {
        item,
        kind,
        status,
        ts: item.ts,
        ...(status === "pending" && kind === "deposit" && !unpriced
          ? { arriving: { at: since === undefined ? undefined : arrivalAhead(grid, since, now) } }
          : {}),
        sign: status === "recovered" || unpriced ? "" : kind === "deposit" ? "+" : MINUS,
        figure: assetFigure(units, asset.decimals, asset.symbol, PLACES),
        usd: unpriced ? undefined : unitsUsd(units, asset.decimals, price),
        ...(unpriced && { unpriced }),
      },
    ]
  })
  return rows.sort(runningThenNewest).slice(0, limit)
}

const running = (row: AssetActivityRow) => (row.status === "pending" ? 0 : 1)
const runningThenNewest = (a: AssetActivityRow, b: AssetActivityRow) =>
  running(a) - running(b) || b.ts - a.ts

/**
 * The Investments overview's activity rows: what moves each investing asset the wallet knows,
 * those still running first, then the newest; at most `limit`. Undefined until the feed and the
 * assets are read, so every row shows at once. None once the assets' read failed: the overview's
 * asset list reports it. A row's dollar worth shows once the prices are read.
 */
export function selectInvestPreview({
  feed,
  assets,
  prices,
  symbolOf,
  grid,
  now,
  limit,
}: {
  feed: Pick<Feed, "items" | "hydrated">
  /** Every investing asset, with its decimals, read in one load. */
  assets: QueryState<readonly SpotAsset[]>
  prices: QueryState<readonly SpotPriceRead[]>
  /** The symbol an asset's amounts show. */
  symbolOf: (id: string) => string
  grid: ArrivalGrid | undefined
  now: number
  limit: number
}): AssetActivityRow[] | undefined {
  if (!feed.hydrated || assets.status === "pending") return undefined
  if (assets.status === "failed") return []
  const priced = prices.status === "ready" ? prices.value : []
  return assets.value
    .flatMap((asset) => {
      const read = priced.find((p) => p.asset.id === asset.id)
      return selectAssetActivity({
        items: feed.items.filter((item) => movesAsset(item, asset)),
        asset: { decimals: asset.decimals, symbol: symbolOf(asset.id) },
        price: read && !("failed" in read) ? read : undefined,
        grid,
        now,
        limit,
      })
    })
    .sort(runningThenNewest)
    .slice(0, limit)
}
