/**
 * The relayer tip a frozen-portal refund offers. The refund proof commits to its tip, so the refund cannot be
 * simulated before it is proved. Oxide's quote prices its measured gas instead, as `quoteSkyReleaseTip` does.
 *
 * The tip is the refund's only cost: oxide's `FeeChargingExecutorBase` takes `FEE` on `Flow.Withdrawal` alone, and
 * the portal runs refunds under their own flows.
 */
import {
  UINT256_EXTRA_CALLDATA_GAS,
  estimateL1OperationFeeValues,
} from "@oxide/oxide-client/l1_operation_quote.js"
import type { PublicClient } from "viem"
import { readTipPrices, tipQuote, withTipMargin, type TipTokenPrice } from "./tipQuote.js"

/** L1 gas the relayer spends on one frozen refund through its `OperationExecutor` (OX-1913). */
export const FROZEN_REFUND_GAS = 2_300_000n

export interface FrozenRefundTipQuote {
  /** The tip to commit: `minPayout` with `L1_OPERATION_TIP_MARGIN_BPS`. Source token units. */
  relayerTip: bigint
  /** The relayer's floor for the refund now. */
  minPayout: bigint
}

/** Quotes on the L1 that runs the refund. Errors propagate: no fixed tip replaces a failed quote. */
export async function quoteFrozenRefundTip(
  client: Pick<PublicClient, "getBlock" | "estimateMaxPriorityFeePerGas" | "readContract">,
  args: {
    chainId: bigint
    /** The source token, as the relayer values the refund's payout. An 18-dec dollar token by default. */
    token?: TipTokenPrice
  },
): Promise<FrozenRefundTipQuote> {
  const [block, feeValues, prices] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    estimateL1OperationFeeValues(client),
    readTipPrices(client, { eth: { chainId: args.chainId }, token: args.token }),
  ])
  // The relayer covers the two gas-cost words of the executor call, as oxide's quote does.
  const minPayout = tipQuote(prices, {
    gasToCover: FROZEN_REFUND_GAS + 2n * UINT256_EXTRA_CALLDATA_GAS,
    block,
    feeValues,
  })
  return { relayerTip: withTipMargin(minPayout), minPayout }
}
