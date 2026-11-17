import type { CoinPricing, QueryState } from "@obsidion/front-core"
import { getAddress, type Address } from "viem"

/** USD per whole token, as a fraction. */
export interface UsdRate {
  numerator: bigint
  denominator: bigint
}

/** A wallet's balance of one coin, as a picker row shows it. */
export interface CoinBalanceFigure {
  atomic: bigint
  decimals: number
  /** Its value in dollars, 18 decimals; absent where the coin has no price. */
  usd?: bigint
}

/**
 * Whose balances the picker shows: the saved wallet a flow started from, which it sends from, even
 * before it connects; else the connected account.
 */
export const balanceAccount = (
  saved: { address: string } | undefined,
  connected: Address | null | undefined,
): Address | undefined => (saved ? getAddress(saved.address) : connected ?? undefined)

/** A read's value; nothing while unread or failed. */
export const readValue = <T>(s: QueryState<T>): T | undefined =>
  s.status === "ready" ? s.value : undefined

/** The rate `pricing` names, given the ETH feed's answer at `feedDecimals` where it is read. */
export function coinUsdRate(
  pricing: CoinPricing,
  eth: { answer: bigint; feedDecimals: bigint } | undefined,
): UsdRate | undefined {
  if (pricing === "nominal") return { numerator: 1n, denominator: 1n }
  if (pricing === "eth" && eth)
    return { numerator: eth.answer, denominator: 10n ** eth.feedDecimals }
  return undefined
}

/** The row's balance: none while it or its decimals are unread, or when it is zero. */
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
