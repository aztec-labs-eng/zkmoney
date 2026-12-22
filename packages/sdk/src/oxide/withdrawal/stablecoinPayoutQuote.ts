// The wallet's terms for a payout the release swaps: its decimals, and the `minOut` buffer under its quote.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bufferedMinOut } from "../holdings/moveQuote.js"

/** The decimals of what a payout pays: USDC and USDT have 6 on mainnet, where alone the executor swaps. */
export const stablecoinPayoutDecimals = (output: "DAI" | "USDC" | "USDT"): number =>
  output === "DAI" ? DEFAULT_DECIMALS : 6

/**
 * How far under the quote a payout's `minOut` sits: the PSM's fee or the pool's price can move while the burn is
 * proven, and a release under `minOut` waits for `recover`.
 */
export const STABLECOIN_PAYOUT_BUFFER_BPS = 50n

/** The `minOut` a payout the quote priced at `expectedOut` commits to. */
export function stablecoinPayoutMinOut(expectedOut: bigint): bigint {
  return bufferedMinOut(expectedOut, STABLECOIN_PAYOUT_BUFFER_BPS)
}
