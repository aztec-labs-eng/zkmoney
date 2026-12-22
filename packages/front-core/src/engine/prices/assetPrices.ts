import { parseUnits } from "viem"
import { WalletError } from "../errors"
import type { Query, QueryFactory } from "../runtime/query"

export const USD_PRICE_DECIMALS = 8

export const PRICE_TIMEFRAMES = ["1H", "1D", "1W", "1M", "1Y"] as const
export type PriceTimeframe = (typeof PRICE_TIMEFRAMES)[number]

const CHART_POINTS: Readonly<
  Record<PriceTimeframe, { span: number; period: string; seconds: number }>
> = {
  "1H": { span: 12, period: "5m", seconds: 300 },
  "1D": { span: 24, period: "1h", seconds: 3_600 },
  "1W": { span: 42, period: "4h", seconds: 14_400 },
  "1M": { span: 30, period: "1d", seconds: 86_400 },
  "1Y": { span: 52, period: "1w", seconds: 604_800 },
}

const DAY_CHANGE_STEP_S = 60

const MAX_USD = 1e15

const PRICE_REFRESH_MS = 60_000

export interface AssetPrice {
  usd: bigint
  at: number
}

export interface AssetPriceReads {
  price(coin: string, signal: AbortSignal): Promise<AssetPrice>
  dayChange(coin: string, signal: AbortSignal): Promise<number>
  chart(coin: string, timeframe: PriceTimeframe, signal: AbortSignal): Promise<AssetPrice[]>
}

const unavailable = (detail: string, cause?: unknown) =>
  new WalletError("price.unavailable", detail, { cause })

function usdPrice(price: unknown, at: unknown, coin: string): AssetPrice {
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0 || price > MAX_USD) {
    throw unavailable(`${coin}: price ${String(price)}`)
  }
  if (typeof at !== "number" || !Number.isFinite(at)) {
    throw unavailable(`${coin}: timestamp ${String(at)}`)
  }
  const usd = parseUnits(price.toFixed(USD_PRICE_DECIMALS), USD_PRICE_DECIMALS)
  if (usd === 0n) throw unavailable(`${coin}: price ${String(price)}`)
  return { usd, at }
}

function fieldsOf(answer: unknown, coin: string): Record<string, unknown> {
  if (typeof answer !== "object" || answer === null) {
    throw unavailable(`${coin}: answer ${String(answer)}`)
  }
  return answer as Record<string, unknown>
}

export function defillamaPrices(
  baseUrl: string,
  now: () => number,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): AssetPriceReads {
  const seconds = (step: number) => Math.floor(now() / 1000 / step) * step
  const coinOf = async (path: string, coin: string, signal: AbortSignal): Promise<unknown> => {
    const response = await fetchImpl(`${baseUrl}${path}`, { signal }).catch((e: unknown) => {
      throw unavailable(`${coin}: no answer`, e)
    })
    if (!response.ok) throw unavailable(`${coin}: status ${response.status}`)
    const body = (await response.json().catch((e: unknown) => {
      throw unavailable(`${coin}: not JSON`, e)
    })) as { coins?: Record<string, unknown> } | null
    const found = Object.entries(body?.coins ?? {}).find(
      ([id]) => id.toLowerCase() === coin.toLowerCase(),
    )
    if (!found) throw unavailable(`${coin}: not priced`)
    return found[1]
  }
  return {
    async price(coin, signal) {
      const read = fieldsOf(await coinOf(`/prices/current/${coin}`, coin, signal), coin)
      return usdPrice(read.price, read.timestamp, coin)
    },
    async dayChange(coin, signal) {
      const at = seconds(DAY_CHANGE_STEP_S)
      const percent = await coinOf(`/percentage/${coin}?period=24h&timestamp=${at}`, coin, signal)
      if (typeof percent !== "number" || !Number.isFinite(percent)) {
        throw unavailable(`${coin}: change ${String(percent)}`)
      }
      return Math.round(percent * 100)
    },
    async chart(coin, timeframe, signal) {
      const { span, period, seconds: step } = CHART_POINTS[timeframe]
      const start = seconds(step) - (span - 1) * step
      const path = `/chart/${coin}?period=${period}&span=${span}&start=${start}`
      const { prices } = fieldsOf(await coinOf(path, coin, signal), coin)
      if (!Array.isArray(prices) || prices.length === 0) throw unavailable(`${coin}: no chart`)
      return prices.map((point: { price?: unknown; timestamp?: unknown } | null) =>
        usdPrice(point?.price, point?.timestamp, coin),
      )
    },
  }
}

export interface AssetPrices {
  price: Query<[coin: string], AssetPrice>
  dayChange: Query<[coin: string], number>
  chart: Query<[coin: string, timeframe: PriceTimeframe], AssetPrice[]>
}

export function assetPrices(query: QueryFactory, reads: AssetPriceReads): AssetPrices {
  return {
    price: query("assetPrice", { load: reads.price, poll: PRICE_REFRESH_MS }),
    dayChange: query("assetDayChange", { load: reads.dayChange, poll: PRICE_REFRESH_MS }),
    chart: query("assetChart", { load: reads.chart, poll: PRICE_REFRESH_MS }),
  }
}
