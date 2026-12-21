import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  MARKET_FIGURE_DECIMALS,
  USD_PRICE_DECIMALS,
  spotUsd,
  type AssetMarket,
  type AssetPrice,
  type InvestLineFigures,
  type PriceTimeframe,
  type BalanceView,
  type QueryState,
} from "@obsidion/front-core/headless"
import { formatDateLabel, formatTimeLabel } from "../../dateLabels"
import { assetFigure, usdAtomicFloor, usdCharge } from "../../format"
import { selectFigure, tokensSync, type Figure, type FigureSync } from "../../balanceFigure"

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

/**
 * The units of a token with `decimals` that `usd` dollars, at `DEFAULT_DECIMALS`, buy at `price`,
 * rounded down. Absent while the price is unread or zero.
 */
export const usdUnits = (
  usd: bigint,
  decimals: number,
  price: Pick<AssetPrice, "usd"> | undefined,
): bigint | undefined =>
  price && price.usd > 0n
    ? (usd * 10n ** BigInt(decimals + USD_PRICE_DECIMALS)) /
      (price.usd * 10n ** BigInt(DEFAULT_DECIMALS))
    : undefined

/**
 * What a trade's typed `amount` comes to at `price`: the asset a buy's dollars get, or a sale's
 * units' worth in dollars. Absent while the amount or the price is unread.
 */
export const tradeEquivalent = (
  side: "buy" | "sell",
  amount: bigint | undefined,
  asset: { decimals: number; symbol: string },
  price: Pick<AssetPrice, "usd"> | undefined,
): string | undefined => {
  if (amount === undefined) return undefined
  if (side === "sell") return unitsUsd(amount, asset.decimals, price)
  const units = usdUnits(amount, asset.decimals, price)
  return units === undefined ? undefined : assetFigure(units, asset.decimals, asset.symbol)
}

/** `4.18`: hundredths of a percent, unsigned, as a view shows them. */
const percentText = (hundredths: number): string => {
  const abs = Math.abs(hundredths)
  return `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`
}

const directionOf = (change: number | bigint): DayMove["direction"] =>
  change > 0 ? "up" : change < 0 ? "down" : "flat"

/** What `value` was worth a day ago, from `change`: the day's move in hundredths of a percent. */
const dayBefore = (value: bigint, change: number): bigint => {
  const from = 10_000n + BigInt(change)
  return from > 0n ? (value * 10_000n) / from : value
}

/** What a line shows for its worth. */
export type LineFigure =
  | { kind: "hidden" }
  | { kind: "unpriced" }
  /**
   * At `DEFAULT_DECIMALS`: its value, or nothing when none of the asset is held. `final` is false
   * while it may still change.
   */
  | { kind: "worth"; usd: bigint; final: boolean }

/**
 * What `line` shows for its worth; undefined while it is unknown, as {@link selectFigure} says, and
 * while the units held wait on a price that has not failed.
 */
export function lineFigure(
  { units, value, priceFailed }: Pick<InvestLineFigures, "units" | "value" | "priceFailed">,
  hidden: boolean,
  sync: FigureSync,
): LineFigure | undefined {
  if (hidden) return { kind: "hidden" }
  const worth = selectFigure(value ?? (units === 0n ? 0n : undefined), sync)
  if (worth.value !== undefined)
    return { kind: "worth", usd: worth.value, final: worth.state === "final" }
  return (units ?? 0n) > 0n && priceFailed ? { kind: "unpriced" } : undefined
}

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
  const before = dayBefore(price.usd, change)
  const moved = price.usd > before ? price.usd - before : before - price.usd
  return { direction: directionOf(change), usd: priceUsd(moved), percent: percentText(change) }
}

/**
 * The day's move of a holding worth `value`, at `DEFAULT_DECIMALS`, whose asset moved by
 * `change`: the dollars it gained or lost, and the asset's percent.
 */
export function worthMove(value: bigint, change: number): DayMove {
  const before = dayBefore(value, change)
  const moved = value > before ? value - before : before - value
  return {
    direction: directionOf(change),
    usd: usdAtomicFloor(moved),
    percent: percentText(change),
  }
}

/** How a set of holdings moved over a day, as a percent of what they were worth a day before. */
export type PercentMove = Pick<DayMove, "direction" | "percent">

/**
 * The day's move of `lines` together: each line's worth now against its worth a day ago, by its
 * asset's change in `changes`, at the same index. Undefined while nothing held is worth anything,
 * and until the change of every line that is has been read.
 */
export function selectDayMove(
  lines: readonly Pick<InvestLineFigures, "value">[],
  changes: readonly QueryState<number>[],
): PercentMove | undefined {
  let now = 0n
  let before = 0n
  for (const [index, { value }] of lines.entries()) {
    if (!value) continue
    const change = changes[index]
    if (change?.status !== "ready") return undefined
    now += value
    before += dayBefore(value, change.value)
  }
  if (now === 0n || before === 0n) return undefined
  const hundredths = Number(((now - before) * 10_000n) / before)
  return { direction: directionOf(hundredths), percent: percentText(hundredths) }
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

/** Each magnitude a market figure is shown in, largest first, by its power of ten. */
const MAGNITUDES = [
  { exponent: 12, suffix: "T" },
  { exponent: 9, suffix: "B" },
  { exponent: 6, suffix: "M" },
  { exponent: 3, suffix: "K" },
] as const

/**
 * `211.91B`: a market figure at `MARKET_FIGURE_DECIMALS`, in its largest magnitude with two
 * decimals, truncated; under a thousand, as `950.25`.
 */
export function compactFigure(figure: bigint): string {
  const scale = 10n ** BigInt(MARKET_FIGURE_DECIMALS)
  const magnitude = MAGNITUDES.find(({ exponent }) => figure >= 10n ** BigInt(exponent) * scale)
  const hundredths = magnitude
    ? (figure * 100n) / (10n ** BigInt(magnitude.exponent) * scale)
    : (figure * 100n) / scale
  const shown = `${(hundredths / 100n).toLocaleString("en-US")}.${String(
    hundredths % 100n,
  ).padStart(2, "0")}`
  return `${shown}${magnitude?.suffix ?? ""}`
}

/** What a screen shows of an asset's market figures, as `$211.91B` and `122.24M ETH`. */
export interface MarketView {
  marketCap: string
  volume24h: string
  fullyDiluted: string
  totalSupply: string
}

/** The figures a screen shows; undefined until read, and while a failed read holds none. */
export function selectMarketView(
  market: QueryState<AssetMarket>,
  symbol: string,
): MarketView | undefined {
  if (market.status !== "ready") return undefined
  const { marketCapUsd, volume24hUsd, fullyDilutedUsd, totalSupply } = market.value
  return {
    marketCap: `$${compactFigure(marketCapUsd)}`,
    volume24h: `$${compactFigure(volume24hUsd)}`,
    fullyDiluted: `$${compactFigure(fullyDilutedUsd)}`,
    totalSupply: `${compactFigure(totalSupply)} ${symbol}`,
  }
}

/** How the price moved over a chart's range, with the range it is for. */
export type RangeMove = PercentMove & { range: PriceTimeframe }

/**
 * How the price moved over `range`: the source's 24-hour change on `1D`, else from the chart's
 * first price to the live one, so it agrees with the line drawn. Undefined until both are read.
 */
export function selectRangeMove(
  price: QueryState<AssetPrice>,
  change: QueryState<number>,
  chart: ChartView | "failed" | undefined,
  range: PriceTimeframe,
): RangeMove | undefined {
  if (price.status !== "ready") return undefined
  if (range === "1D") {
    if (change.status !== "ready") return undefined
    return { direction: directionOf(change.value), percent: percentText(change.value), range }
  }
  const from = typeof chart === "object" ? chart.prices[0] : undefined
  if (!from) return undefined
  const hundredths = Number(((price.value.usd - from) * 10_000n) / from)
  return { direction: directionOf(hundredths), percent: percentText(hundredths), range }
}

/** A chart's prices, oldest first, and whether the last is over or under the first. */
export interface ChartView {
  prices: readonly bigint[]
  /** When each price was priced, in unix seconds. */
  at: readonly number[]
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
  return {
    prices,
    at: chart.value.map((point) => point.at),
    direction: last > first ? "up" : last < first ? "down" : "flat",
  }
}

/** The timeframes whose points are hours apart or less, so a point names its time of day. */
const TIMED: ReadonlySet<PriceTimeframe> = new Set(["1H", "1D", "1W"])

/** A point's time is shown to the nearest 5 minutes: the source prices a moment off the mark. */
const SHOWN_STEP_S = 300

/**
 * The price at a chart's `index`th point and when it was priced, as `14 December, 09:00` or, on a
 * timeframe of days, `14 December 2026`. `today` is any moment of the day that reads as today.
 */
export function chartPointView(
  chart: ChartView,
  index: number,
  timeframe: PriceTimeframe,
  today: number,
): { price: string; when: string } | undefined {
  const usd = chart.prices[index]
  const at = chart.at[index]
  if (usd === undefined || at === undefined) return undefined
  const ms = Math.round(at / SHOWN_STEP_S) * SHOWN_STEP_S * 1000
  const date = new Date(ms)
  const when = TIMED.has(timeframe)
    ? `${formatDateLabel(ms, today)}, ${formatTimeLabel(ms)}`
    : `${date.getDate()} ${date.toLocaleString("en-US", { month: "long" })} ${date.getFullYear()}`
  return { price: priceUsd(usd), when }
}

/**
 * Investments' figure, on Portfolio and on Investments alike: the assets' worth as last read plus
 * the dollars `arriving` that buys spent and have yet to land, unknown while an asset held is
 * unpriced.
 */
export const selectInvestFigure = (
  view: Pick<BalanceView, "syncing" | "readTokens">,
  {
    investValue,
    arriving,
    investTokens,
  }: { investValue: bigint | undefined; arriving: bigint; investTokens: readonly string[] },
): Figure =>
  selectFigure(
    investValue === undefined ? undefined : investValue + arriving,
    tokensSync(view, investTokens),
  )
