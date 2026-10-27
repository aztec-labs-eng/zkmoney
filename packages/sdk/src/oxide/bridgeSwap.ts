/**
 * A bridge swap is one withdrawal through the source bridge's `MultiStepExecutor` that swaps on L1 and deposits the
 * output into the destination bridge. Its relayer tip pays the finalization's gas in the source token.
 */
import {
  UINT256_EXTRA_CALLDATA_GAS,
  estimateL1OperationFeeValues,
} from "@oxide/oxide-client/l1_operation_quote.js"
import type { Address, PublicClient } from "viem"
import type { RelayerTipEstimate } from "./l1OperationQuote.js"
import { readTipPrices, tipQuote, withTipMargin, type TipTokenPrice } from "./tipQuote.js"

/**
 * Gas of a bridge swap's finalization: the portal's withdrawal (as `SKY_RELEASE_GAS`'s stake), one Uniswap V3 hop and
 * a portal deposit. An estimate until a mainnet fork measures it.
 */
export const BRIDGE_SWAP_GAS = 480_000n

/**
 * The tip a bridge swap offers the relayer that finalizes it: the relayer's floor for the measured gas with the
 * wallet's margin. A `MultiStepExecutor` has no withdrawal subsidy, so nothing is netted. `token` values the source
 * token as the relayer must.
 */
export async function quoteBridgeSwapTip(
  client: Pick<PublicClient, "getBlock" | "estimateMaxPriorityFeePerGas" | "readContract">,
  args: { ethUsdFeed: Address; token: TipTokenPrice },
): Promise<RelayerTipEstimate> {
  const [block, feeValues, prices] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    estimateL1OperationFeeValues(client),
    readTipPrices(client, { eth: { feed: args.ethUsdFeed }, token: args.token }),
  ])
  const minPayout = tipQuote(prices, {
    gasToCover: BRIDGE_SWAP_GAS + 2n * UINT256_EXTRA_CALLDATA_GAS,
    block,
    feeValues,
  })
  return {
    relayerTip: withTipMargin(minPayout),
    minPayout,
    gasUsed: BRIDGE_SWAP_GAS,
    maxFeePerGas: feeValues.maxFeePerGas,
    usdPerEth: prices.usdPerEth,
    baseFee: block.baseFeePerGas ?? 0n,
    priorityFee: feeValues.maxPriorityFeePerGas,
  }
}
