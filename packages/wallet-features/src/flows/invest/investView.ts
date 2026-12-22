import {
  MARKET_FIGURE_DECIMALS,
  USD_PRICE_DECIMALS,
  spotUsd,
  type AssetMarket,
  type AssetPrice,
  type InvestLineFigures,
  type PriceTimeframe,
  type QueryState,
} from "@obsidion/front-core/headless"
import { formatDateLabel, formatTimeLabel } from "../../dateLabels"
import { usdAtomicFloor, usdCharge } from "../../format"
import { selectFigure, type FigureSync } from "../../balanceFigure"

export const priceUsd = (usd: bigint): string => usdAtomicFloor(usd, USD_PRICE_DECIMALS)

export const unitsUsd = (
  units: bigint,
  decimals: number,
  price: Pick<AssetPrice, "usd"> | undefined,
): string | undefined => (price ? usdCharge(spotUsd(units, decimals, price)) : undefined)

const percentText = (hundredths: number): string => {
  const abs = Math.abs(hundredths)
  return `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`
}

const directionOf = (change: number | bigint): DayMove["direction"] =>
  change > 0 ? "up" : change < 0 ? "down" : "flat"

const dayBefore = (value: bigint, change: number): bigint => {
  const from = 10_000n + BigInt(change)
  return from > 0n ? (value * 10_000n) / from : value
}

export type LineFigure =
  | { kind: "hidden" }
  | { kind: "unpriced" }
  | { kind: "worth"; usd: bigint; final: boolean }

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

export interface DayMove {
  direction: "up" | "down" | "flat"
  usd: string
  percent: string
}

export function dayMove(price: Pick<AssetPrice, "usd">, change: number): DayMove {
  const before = dayBefore(price.usd, change)
  const moved = price.usd > before ? price.usd - before : before - price.usd
  return { direction: directionOf(change), usd: priceUsd(moved), percent: percentText(change) }
}

export function worthMove(value: bigint, change: number): DayMove {
  const before = dayBefore(value, change)
  const moved = value > before ? value - before : before - value
  return {
    direction: directionOf(change),
    usd: usdAtomicFloor(moved),
    percent: percentText(change),
  }
}

export type PercentMove = Pick<DayMove, "direction" | "percent">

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

export interface PriceView {
  price?: string
  move?: DayMove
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

const MAGNITUDES = [
  { exponent: 12, suffix: "T" },
  { exponent: 9, suffix: "B" },
  { exponent: 6, suffix: "M" },
  { exponent: 3, suffix: "K" },
] as const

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

export interface MarketView {
  marketCap: string
  volume24h: string
  fullyDiluted: string
  totalSupply: string
}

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

export type RangeMove = PercentMove & { range: PriceTimeframe }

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

export interface ChartView {
  prices: readonly bigint[]
  at: readonly number[]
  direction: DayMove["direction"]
}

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

const TIMED: ReadonlySet<PriceTimeframe> = new Set(["1H", "1D", "1W"])

const SHOWN_STEP_S = 300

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
