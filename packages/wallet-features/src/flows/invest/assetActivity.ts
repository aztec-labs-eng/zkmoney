import { parseUnits } from "viem"
import type { ArrivalGrid, AssetPrice, FeedItem } from "@obsidion/front-core/headless"
import { arrivalAhead, depositUnits, rescale } from "./investAsset"
import { unitsUsd } from "./investView"

/** The most decimals an activity amount shows, and the fewest. */
const MAX_PLACES = 4
const MIN_PLACES = 2

/** U+2212, the minus sign an amount that leaves shows. */
const MINUS = "\u2212"

/** One row of an investing asset's activity, as its page lists it. */
export interface AssetActivityRow {
  item: FeedItem
  kind: "deposit" | "withdraw"
  /** `pending` while it runs, `done` once it landed, `failed` once it stopped. */
  status: "pending" | "done" | "failed"
  /** When it started, ms epoch. */
  ts: number
  /**
   * While a deposit runs: when it should arrive, ms epoch, or undefined to say only that it is
   * coming. Absent once it ends, and on a withdrawal.
   */
  arriving?: { at: number | undefined }
  /** `+` for a deposit, U+2212 for a withdrawal. */
  sign: "+" | typeof MINUS
  /** The units it moves, at two to four decimals, floored: `0.50`. */
  figure: string
  /** The amount's worth in dollars; undefined while the price is unread. */
  usd: string | undefined
}

/** `0.5` as `0.50`, `0.029091` as `0.029`: floored to four decimals, at least two shown. */
export function activityFigure(units: bigint, decimals: number): string {
  const places = Math.min(MAX_PLACES, decimals)
  const scale = 10n ** BigInt(places)
  const shown = units / 10n ** BigInt(decimals - places)
  const fraction = String(shown % scale)
    .padStart(places, "0")
    .replace(/0+$/, "")
    .padEnd(Math.min(MIN_PLACES, places), "0")
  return `${shown / scale}${fraction ? `.${fraction}` : ""}`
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
  asset: { decimals: number }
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
        sign: kind === "deposit" ? "+" : MINUS,
        figure: activityFigure(units, asset.decimals),
        usd: unitsUsd(units, asset.decimals, price),
      },
    ]
  })
  const running = (row: AssetActivityRow) => (row.status === "pending" ? 0 : 1)
  return rows.sort((a, b) => running(a) - running(b) || b.ts - a.ts).slice(0, limit)
}
