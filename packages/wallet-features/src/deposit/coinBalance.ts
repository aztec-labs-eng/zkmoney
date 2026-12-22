// hermes-check: skipped until S9 -- ZKM-2271
import type { QueryState } from "@obsidion/front-core/headless"
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import { getAddress, type Address } from "viem"

export interface UsdRate {
  numerator: bigint
  denominator: bigint
}

export type CoinPricing = "nominal" | "eth" | undefined

export interface CoinBalanceFigure {
  atomic: bigint
  decimals: number
  usd?: bigint
}

export const balanceAccount = (
  saved: { address: string } | undefined,
  connected: Address | null | undefined,
): Address | undefined => (saved ? getAddress(saved.address) : connected ?? undefined)

export const readValue = <T>(s: QueryState<T>): T | undefined =>
  s.status === "ready" ? s.value : undefined

const ETH_PRICED: ReadonlySet<string> = new Set(["ETH", "WETH"])

export const coinPricing = (coins: readonly { symbol: string }[], symbol: string): CoinPricing =>
  coins.some((c) => c.symbol === symbol) ? "nominal" : ETH_PRICED.has(symbol) ? "eth" : undefined

export function coinUsdRate(
  pricing: CoinPricing,
  eth: { answer: bigint; feedDecimals: bigint } | undefined,
): UsdRate | undefined {
  if (pricing === "nominal") return { numerator: 1n, denominator: 1n }
  if (pricing === "eth" && eth)
    return { numerator: eth.answer, denominator: 10n ** eth.feedDecimals }
  return undefined
}

export function coinBalanceFigure(
  atomic: bigint | undefined,
  decimals: number | undefined,
  rate: UsdRate | undefined,
): CoinBalanceFigure | undefined {
  if (atomic === undefined || decimals === undefined || atomic === 0n) return undefined
  if (!rate) return { atomic, decimals }
  const usd = (atomic * rate.numerator * 10n ** 18n) / (rate.denominator * 10n ** BigInt(decimals))
  return { atomic, decimals, usd }
}
