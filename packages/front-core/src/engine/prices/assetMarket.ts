import { parseUnits } from "viem"
import { WalletError } from "../errors"
import type { Query, QueryFactory } from "../runtime/query"

const MARKET_REFRESH_MS = 6 * 60 * 60_000

const MARKET_RETRY = { baseMs: 5_000, maxMs: 5 * 60_000 }

export const MARKET_FIGURE_DECIMALS = 2

const MAX_FIGURE = 1e18

export interface AssetMarket {
  marketCapUsd: bigint
  volume24hUsd: bigint
  fullyDilutedUsd: bigint
  totalSupply: bigint
}

export type AssetMarketRead = (id: number, signal: AbortSignal) => Promise<AssetMarket>

const unavailable = (detail: string, cause?: unknown) =>
  new WalletError("price.unavailable", detail, { cause })

function figure(value: unknown, name: string, id: number): bigint {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > MAX_FIGURE) {
    throw unavailable(`cmc ${id}: ${name} ${String(value)}`)
  }
  return parseUnits(value.toFixed(MARKET_FIGURE_DECIMALS), MARKET_FIGURE_DECIMALS)
}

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

export type AssetMarkets = Query<[id: number], AssetMarket>

export function assetMarkets(query: QueryFactory, read: AssetMarketRead): AssetMarkets {
  return query("assetMarket", { load: read, poll: MARKET_REFRESH_MS, retry: MARKET_RETRY })
}
