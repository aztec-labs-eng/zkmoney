/**
 * The relayer tip a frozen-portal refund offers. The refund proof commits to its tip, so the refund cannot be
 * simulated before it is proved. Oxide's quote prices its measured gas instead, as `quoteSkyReleaseTip` does.
 */
import {
  priceFeedForChainId,
  readUsdPerEth,
  weiToUSD,
} from "@oxide/oxide-client/eth_usd_price_feed.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  WEI_PER_ETH,
  estimateL1OperationFeeValues,
  gasCostAtQuotePrice,
} from "@oxide/oxide-client/l1_operation_quote.js"
import type { PublicClient } from "viem"
import { FROZEN_REFUND_TIP_MARGIN_BPS } from "@obsidion/core/constants"

/** L1 gas the relayer spends on one frozen refund through its `OperationExecutor` (OX-1913). */
export const FROZEN_REFUND_GAS = 2_300_000n

export interface FrozenRefundTipQuote {
  /** The tip to commit: `minPayout` with `FROZEN_REFUND_TIP_MARGIN_BPS`. 18-dec token units. */
  relayerTip: bigint
  /** The relayer's floor for the refund now. */
  minPayout: bigint
}

/** Quotes on the L1 that runs the refund. Errors propagate: no fixed tip replaces a failed quote. */
export async function quoteFrozenRefundTip(
  client: Pick<PublicClient, "getBlock" | "estimateMaxPriorityFeePerGas" | "readContract">,
  chainId: bigint,
): Promise<FrozenRefundTipQuote> {
  const [block, feeValues, usdPerEth] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    estimateL1OperationFeeValues(client),
    readUsdPerEth(client, priceFeedForChainId(chainId)),
  ])
  // The relayer covers the two gas-cost words of the executor call, as oxide's quote does.
  const minPayout = gasCostAtQuotePrice(
    FROZEN_REFUND_GAS + 2n * UINT256_EXTRA_CALLDATA_GAS,
    block,
    feeValues,
    weiToUSD(WEI_PER_ETH, usdPerEth),
  )
  return { relayerTip: (minPayout * FROZEN_REFUND_TIP_MARGIN_BPS + 9_999n) / 10_000n, minPayout }
}
