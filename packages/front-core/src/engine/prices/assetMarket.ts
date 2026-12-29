import { parseUnits } from "viem"
import { WalletError } from "../errors"
import type { Query, QueryFactory } from "../runtime/query"

/**
 * How often shown market figures are read again. The `/svc/market` proxy keeps an answer as long,
 * which holds each Lambda instance to about 120 CoinMarketCap credits a month per asset.
 */
const MARKET_REFRESH_MS = 6 * 60 * 60_000

/** How soon a failed read is tried again, so a passing error does not hide the figures for hours. */
const MARKET_RETRY = { baseMs: 5_000, maxMs: 5 * 60_000 }

/** A market figure is a whole number of hundredths: of a dollar, or of a token for a supply. */
export const MARKET_FIGURE_DECIMALS = 2

/** No market figure is this large: a figure past it is not one. */
const MAX_FIGURE = 1e18

/** An asset's market figures, each at {@link MARKET_FIGURE_DECIMALS}. */
export interface AssetMarket {
  marketCapUsd: bigint
  /** Traded over the last 24 hours. */
  volume24hUsd: bigint
  /** The market cap if every token that will exist did. */
  fullyDilutedUsd: bigint
  /** In tokens. */
  totalSupply: bigint
}

/** An asset's market figures by CoinMarketCap's id of it. */
export type AssetMarketRead = (id: number, signal: AbortSignal) => Promise<AssetMarket>

const unavailable = (detail: string, cause?: unknown) =>
  new WalletError("price.unavailable", detail, { cause })

/** A JSON number as a market figure. The source answers in floats, so this is where they end. */
function figure(value: unknown, name: string, id: number): bigint {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > MAX_FIGURE) {
    throw unavailable(`cmc ${id}: ${name} ${String(value)}`)
  }
  return parseUnits(value.toFixed(MARKET_FIGURE_DECIMALS), MARKET_FIGURE_DECIMALS)
}

/**
 * CoinMarketCap's latest quote at `baseUrl`, which is the wallet's own `/svc/market` proxy: the
 * proxy adds the API key, so no key ships in the page. An id it does not quote, and any answer it
 * cannot read, is `price.unavailable`.
 */
export function coinmarketcapMarket(
  baseUrl: string,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): AssetMarketRead {
  return async (id, signal) => {
    const response = await fetchImpl(`${baseUrl}/v2/cryptocurrency/quotes/latest?id=${id}`, {
      signal,
    }).catch((e: unknown) => {
      throw unavailable(`cmc ${id}: no answer`, e)
    })
    if (!response.ok) throw unavailable(`cmc ${id}: status ${response.status}`)
    const body = (await response.json().catch((e: unknown) => {
      throw unavailable(`cmc ${id}: not JSON`, e)
    })) as {
      data?: Record<
        string,
        {
          total_supply?: unknown
          quote?: {
            USD?: { market_cap?: unknown; volume_24h?: unknown; fully_diluted_market_cap?: unknown }
          }
        }
      >
    } | null
    const asset = body?.data?.[String(id)]
    const usd = asset?.quote?.USD
    if (!asset || !usd) throw unavailable(`cmc ${id}: not quoted`)
    return {
      marketCapUsd: figure(usd.market_cap, "market cap", id),
      volume24hUsd: figure(usd.volume_24h, "volume", id),
      fullyDilutedUsd: figure(usd.fully_diluted_market_cap, "fully diluted value", id),
      totalSupply: figure(asset.total_supply, "total supply", id),
    }
  }
}

/** An asset's market figures by CoinMarketCap id, read again while shown. */
export type AssetMarkets = Query<[id: number], AssetMarket>

export function assetMarkets(query: QueryFactory, read: AssetMarketRead): AssetMarkets {
  return query("assetMarket", { load: read, poll: MARKET_REFRESH_MS, retry: MARKET_RETRY })
}
