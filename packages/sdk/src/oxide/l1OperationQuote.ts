import { quoteL1Operation } from "@oxide/oxide-client/l1_operation_quote.js"
import type { PublicClient } from "viem"
import { ethUsdFeedOf, withTipMargin, type EthUsdSource } from "./tipQuote.js"

type QuoteArgs = Parameters<typeof quoteL1Operation>[1]
type QuoteClient = Parameters<typeof quoteL1Operation>[0]

/**
 * `quoteL1Operation` through an executor of either shape. Executors deployed before the six-argument `execute` take
 * four, and only the executor's own call succeeds.
 */
export async function quoteEitherExecutor(
  client: QuoteClient,
  args: Omit<QuoteArgs, "executorVersion">,
): ReturnType<typeof quoteL1Operation> {
  try {
    return await Promise.any([
      quoteL1Operation(client, { ...args, executorVersion: "gas-to-cover" }),
      quoteL1Operation(client, { ...args, executorVersion: "legacy" }),
    ])
  } catch (err) {
    const { errors } = err as AggregateError
    const [current, legacy] = errors.map((e) => (e instanceof Error ? e.message : String(e)))
    throw new AggregateError(
      errors,
      `six-argument execute: ${current}; four-argument execute: ${legacy}`,
    )
  }
}

/** The relayer's quote for an L1 operation, and the tip that clears it. Amounts are payout-token units. */
export interface RelayerTipEstimate {
  /** What the operation commits to paying whoever runs it. */
  relayerTip: bigint
  /** What the relayer's `minPayout` demands for this exact transaction now. */
  minPayout: bigint
  /** Gas the transaction used in the simulation, after refunds. */
  gasUsed: bigint
  /** The max fee per gas the relayer would send with, wei. */
  maxFeePerGas: bigint
  /** The ETH/USD feed answer, 8 decimals. */
  usdPerEth: bigint
  /** The base fee the quote was simulated at, wei. */
  baseFee: bigint
  /** The priority fee the relayer would sign, wei. */
  priorityFee: bigint
}

/**
 * Simulates the operation as the relayer will send it. Oxide's `minPayout` is 18-dec USD, which the relayer takes as
 * payout-token units, so it is the tip's floor in the payout token.
 */
export async function quoteL1OperationTip(
  client: QuoteClient,
  args: Omit<QuoteArgs, "executorVersion" | "ethUsdFeed"> & { eth: EthUsdSource },
): Promise<RelayerTipEstimate> {
  const { eth, ...simulation } = args
  const quote = await quoteEitherExecutor(client, { ...simulation, ethUsdFeed: ethUsdFeedOf(eth) })
  const minPayout = quote.minPayout
  return {
    relayerTip: withTipMargin(minPayout),
    minPayout,
    gasUsed: quote.gasUsed,
    maxFeePerGas: quote.maxFeePerGas,
    usdPerEth: quote.usdPerEth,
    baseFee: quote.baseFeePerGas,
    priorityFee: quote.maxPriorityFeePerGas,
  }
}
