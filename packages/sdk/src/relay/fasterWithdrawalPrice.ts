/** What a faster withdrawal costs its user, in the burned token. */
import { weiToUSD } from "@obsidion/app-client/eth_usd_price_feed.js"
import { earlyProofCost, type RelayQuoteInputs } from "./relayQuote.js"

/** The price is a whole number of cents. */
const CENT = 10n ** 16n

/**
 * The price of a faster withdrawal whose burn is the epoch's `checkpoints`-th checkpoint, in units of an 18-decimal
 * dollar token: the `earlyProofCost` that its latency tip pays the prover in AZTEC. The burn pays it to the fee jar
 * in its fee cut. `usdPerEth` is `readEthUsd`'s price.
 */
export function priceFasterWithdrawal(
  inputs: Pick<RelayQuoteInputs, "baseFee" | "priorityFee">,
  checkpoints: bigint,
  usdPerEth: bigint,
): bigint {
  const usd = weiToUSD(earlyProofCost(inputs, checkpoints), usdPerEth)
  return ((usd + CENT - 1n) / CENT) * CENT
}
