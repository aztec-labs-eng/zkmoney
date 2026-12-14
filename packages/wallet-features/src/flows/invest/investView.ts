import {
  USD_PRICE_DECIMALS,
  type AssetPrice,
  type InvestLine,
  type QueryState,
  type SpotAsset,
} from "@obsidion/front-core/headless"
import { formatUnits } from "viem"
import { displayDecimals, usdAtomicFloor } from "../../format"

/**
 * `0.04213 ETH`: `units` floored to the decimals the coin shows. Units too few to show read as
 * less than the smallest figure, never as none.
 */
export function assetUnits(units: bigint, decimals: number, symbol: string): string {
  const places = Math.min(displayDecimals(symbol), decimals)
  const step = 10n ** BigInt(decimals - places)
  const floored = units - (units % step)
  if (units > 0n && floored === 0n) return `<${formatUnits(step, decimals)} ${symbol}`
  return `${formatUnits(floored, decimals)} ${symbol}`
}

/** `$1,729.25`: a dollar price at `USD_PRICE_DECIMALS`, the cents truncated. */
export const priceUsd = (usd: bigint): string => usdAtomicFloor(usd, USD_PRICE_DECIMALS)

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

/** The symbol each investing asset's L1 token counts in, by that token in lowercase. */
export type AssetUnits = ReadonlyMap<string, string>

/** `AssetUnits` of the assets the account sees; undefined until they are read. */
export function selectAssetUnits(
  assets: QueryState<readonly SpotAsset[]>,
  words: Readonly<Record<string, { symbol: string } | undefined>>,
): AssetUnits | undefined {
  if (assets.status !== "ready") return undefined
  return new Map(
    assets.value.flatMap(({ id, held }) => {
      const symbol = words[id]?.symbol
      return symbol ? [[held.underlying.toLowerCase(), symbol] as const] : []
    }),
  )
}

/**
 * The symbol funds on `token` count in when it is an investing asset's: they read in the asset's
 * units, never in dollars.
 */
export const assetUnitOf = (
  units: AssetUnits | undefined,
  token: string | undefined,
): string | undefined => (token ? units?.get(token.toLowerCase()) : undefined)

/** Each listed asset's maximum per deposit, as About limits states it. */
export function selectAssetLimits(
  { lines }: Pick<InvestLine, "lines">,
  words: Readonly<Record<string, { symbol: string } | undefined>>,
): { symbol: string; deposit: string }[] {
  return lines.flatMap(({ asset, exitOnly }) => {
    const symbol = words[asset.id]?.symbol
    return exitOnly || !symbol
      ? []
      : [{ symbol, deposit: assetUnits(asset.txAmountCap, asset.decimals, symbol) }]
  })
}
