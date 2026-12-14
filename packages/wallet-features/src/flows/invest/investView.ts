import {
  USD_PRICE_DECIMALS,
  spotUsd,
  type AssetPrice,
  type QueryState,
} from "@obsidion/front-core/headless"
import { usdAtomicFloor, usdCharge } from "../../format"

/** `$1,729.25`: a dollar price at `USD_PRICE_DECIMALS`, the cents truncated. */
export const priceUsd = (usd: bigint): string => usdAtomicFloor(usd, USD_PRICE_DECIMALS)

/**
 * `$0.10`: what `units` of a token with `decimals` are worth at `price`. Absent while the price
 * is unread.
 */
export const unitsUsd = (
  units: bigint,
  decimals: number,
  price: Pick<AssetPrice, "usd"> | undefined,
): string | undefined => (price ? usdCharge(spotUsd(units, decimals, price)) : undefined)

/** How a price moved over a day, as a view shows it. */
export interface DayMove {
  direction: "up" | "down" | "flat"
  /** The dollars one token moved by, unsigned, as `$75.35`. */
  usd: string
  /** The percent it moved by, unsigned, as `4.18`. */
  percent: string
}

/**
 * The day's move that ends at `price`, from `change`: the move in hundredths of a percent of the
 * price a day ago.
 */
export function dayMove(price: Pick<AssetPrice, "usd">, change: number): DayMove {
  const scale = 10_000n
  const from = scale + BigInt(change)
  const before = from > 0n ? (price.usd * scale) / from : price.usd
  const moved = price.usd > before ? price.usd - before : before - price.usd
  const hundredths = Math.abs(change)
  return {
    direction: change > 0 ? "up" : change < 0 ? "down" : "flat",
    usd: priceUsd(moved),
    percent: `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, "0")}`,
  }
}

/** What a screen shows of an asset's price reads. */
export interface PriceView {
  /** `$1,729.25`; absent until read. */
  price?: string
  /** Absent until the price and its change are both read. */
  move?: DayMove
  /** The price read failed and no earlier price is held. */
  failed: boolean
}

export function selectPriceView(
  price: QueryState<AssetPrice>,
  change: QueryState<number>,
): PriceView {
  if (price.status !== "ready") return { failed: price.status === "failed" }
  return {
    price: priceUsd(price.value.usd),
    ...(change.status === "ready" ? { move: dayMove(price.value, change.value) } : {}),
    failed: false,
  }
}

/** A chart's prices, oldest first, and whether the last is over or under the first. */
export interface ChartView {
  prices: readonly bigint[]
  direction: DayMove["direction"]
}

/** The chart a screen draws; undefined until read, and `failed` when its read failed. */
export function selectChartView(
  chart: QueryState<readonly AssetPrice[]>,
): ChartView | "failed" | undefined {
  if (chart.status === "failed") return "failed"
  if (chart.status !== "ready") return undefined
  const prices = chart.value.map((point) => point.usd)
  const first = prices[0] ?? 0n
  const last = prices.at(-1) ?? 0n
  return { prices, direction: last > first ? "up" : last < first ? "down" : "flat" }
}
