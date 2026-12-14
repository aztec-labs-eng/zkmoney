import { parseUnits } from "viem"
import { WalletError } from "../errors"
import type { Query, QueryFactory } from "../runtime/query"

/** A dollar price is a whole number of 1e-8 dollars, as a USD price feed's answer is. */
export const USD_PRICE_DECIMALS = 8

/** How far back a price chart goes. */
export const PRICE_TIMEFRAMES = ["1H", "1D", "1W", "1M", "1Y"] as const
export type PriceTimeframe = (typeof PRICE_TIMEFRAMES)[number]

/** A timeframe as `span` points, each `period` after the last, ending now. */
const CHART_POINTS: Readonly<Record<PriceTimeframe, { span: number; period: string }>> = {
  "1H": { span: 12, period: "5m" },
  "1D": { span: 24, period: "1h" },
  "1W": { span: 42, period: "4h" },
  "1M": { span: 30, period: "1d" },
  "1Y": { span: 52, period: "1w" },
}

/** How often a shown price is read again. The `/svc/prices` proxy keeps an answer as long. */
const PRICE_REFRESH_MS = 60_000

export interface AssetPrice {
  /** The price of one whole token, at {@link USD_PRICE_DECIMALS}. */
  usd: bigint
  /** When the source priced it, in unix seconds. */
  at: number
}

/** A coin's dollar price reads. `coin` is DefiLlama's id of a token, `<chain>:<address>`. */
export interface AssetPriceReads {
  price(coin: string, signal: AbortSignal): Promise<AssetPrice>
  /** The price's change over the last 24 hours, in hundredths of a percent. */
  dayChange(coin: string, signal: AbortSignal): Promise<number>
  /** The prices of `timeframe`, oldest first. */
  chart(coin: string, timeframe: PriceTimeframe, signal: AbortSignal): Promise<AssetPrice[]>
}

const unavailable = (detail: string, cause?: unknown) =>
  new WalletError("price.unavailable", detail, { cause })

/** A JSON number as a dollar price. The source answers in floats, so this is where they end. */
function usdPrice(price: unknown, at: unknown, coin: string): AssetPrice {
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
    throw unavailable(`${coin}: price ${String(price)}`)
  }
  if (typeof at !== "number" || !Number.isFinite(at)) {
    throw unavailable(`${coin}: timestamp ${String(at)}`)
  }
  return { usd: parseUnits(price.toFixed(USD_PRICE_DECIMALS), USD_PRICE_DECIMALS), at }
}

/**
 * DefiLlama's coins API at `baseUrl`, which is the wallet's own `/svc/prices` proxy on a deployed
 * page. A coin it does not price, and any answer it cannot read, is `price.unavailable`.
 */
export function defillamaPrices(
  baseUrl: string,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): AssetPriceReads {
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
      const read = (await coinOf(`/prices/current/${coin}`, coin, signal)) as {
        price?: unknown
        timestamp?: unknown
      }
      return usdPrice(read.price, read.timestamp, coin)
    },
    async dayChange(coin, signal) {
      const percent = await coinOf(`/percentage/${coin}?period=24h`, coin, signal)
      if (typeof percent !== "number" || !Number.isFinite(percent)) {
        throw unavailable(`${coin}: change ${String(percent)}`)
      }
      return Math.round(percent * 100)
    },
    async chart(coin, timeframe, signal) {
      const { span, period } = CHART_POINTS[timeframe]
      const path = `/chart/${coin}?period=${period}&span=${span}`
      const { prices } = (await coinOf(path, coin, signal)) as { prices?: unknown }
      if (!Array.isArray(prices) || prices.length === 0) throw unavailable(`${coin}: no chart`)
      return prices.map((point: { price?: unknown; timestamp?: unknown } | null) =>
        usdPrice(point?.price, point?.timestamp, coin),
      )
    },
  }
}

/** A coin's dollar price, its change over a day and its chart, each read again while shown. */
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
