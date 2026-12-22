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
import { unitsUsd } from "./investView"

const PLACES = { min: 2, max: 4 }

const MINUS = "\u2212"

export interface AssetActivityRow {
  item: FeedItem
  kind: "deposit" | "withdraw"
  status: "pending" | "done" | "failed" | "recovered"
  ts: number
  arriving?: { at: number | undefined }
  sign: "+" | typeof MINUS | ""
  figure: string
  usd: string | undefined
  unpriced?: true
}

function rowOf(
  item: FeedItem,
  decimals: number,
):
  | (Pick<AssetActivityRow, "kind" | "status" | "unpriced"> & {
      units: bigint
      since: number | undefined
    })
  | undefined {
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
  assets: QueryState<readonly SpotAsset[]>
  prices: QueryState<readonly SpotPriceRead[]>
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
