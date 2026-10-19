import type { StakeQuote, StakingPosition } from "@obsidion/front-core"
import { formatUnits } from "viem"

const AZTEC_DECIMALS = 18

/** An AZTEC amount for display: whole tokens above 1,000, two decimals below. */
export function formatAztec(atomic: bigint): string {
  const value = Number(formatUnits(atomic, AZTEC_DECIMALS))
  const digits = value >= 1_000 ? 0 : 2
  return `${value.toLocaleString("en-US", { maximumFractionDigits: digits })} AZTEC`
}

/** The least a stake may be, so the fees and the swap do not eat it: $50 in DAI. */
export const STAKE_MIN_ATOMIC = 50n * 10n ** 18n

/** The AZTEC the escrow's share floor is worth at the quote's price: the least the stake can land. */
export const minimumAssets = (quote: Pick<StakeQuote, "assets" | "shares" | "minShares">): bigint =>
  quote.shares === 0n ? 0n : (quote.assets * quote.minShares) / quote.shares

/** The vault's realized APY with its window, as "4.12% APY (last 7 days)". */
export function formatApy(apy: NonNullable<StakingPosition["apy"]>): string {
  const days = Math.round(apy.windowSeconds / 86_400)
  return `${(apy.apy * 100).toFixed(2)}% APY (last ${days} ${days === 1 ? "day" : "days"})`
}
