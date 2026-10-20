/**
 * The relayer tip a frozen-portal refund offers. The refund proof commits to its tip, so the refund cannot be
 * simulated before it is proved. Oxide's quote prices its measured gas instead, as `quoteSkyReleaseTip` does.
 */
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { readPlainWithdrawalFee } from "@oxide/oxide-client/executors/plain_withdrawal_executor.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  estimateL1OperationFeeValues,
} from "@oxide/oxide-client/l1_operation_quote.js"
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  type Address,
  type PublicClient,
} from "viem"
import { readTipPrices, tipQuote, withTipMargin, type TipTokenPrice } from "./tipQuote.js"

/** L1 gas the relayer spends on one frozen refund through its `OperationExecutor` (OX-1913). */
export const FROZEN_REFUND_GAS = 2_300_000n

export interface FrozenRefundTipQuote {
  /** The tip to commit: `minPayout` with `L1_OPERATION_TIP_MARGIN_BPS`. Source token units. */
  relayerTip: bigint
  /** The relayer's floor for the refund now. */
  minPayout: bigint
  /** The source executor's `FEE`, which a refund pays besides the tip. */
  fee: bigint
}

/** The source executor's `FEE`. An executor without one, as the Aztec v5 deployments have, charges none. */
export async function readFrozenRefundFee(
  client: Pick<PublicClient, "readContract">,
  executor: Address,
): Promise<bigint> {
  try {
    return await readPlainWithdrawalFee(client, EthAddress.fromString(executor))
  } catch (error) {
    const absent =
      error instanceof BaseError &&
      error.walk(
        (cause) =>
          cause instanceof ContractFunctionRevertedError ||
          cause instanceof ContractFunctionZeroDataError,
      )
    if (absent) return 0n
    throw error
  }
}

/** Quotes on the L1 that runs the refund. Errors propagate: no fixed tip replaces a failed quote. */
export async function quoteFrozenRefundTip(
  client: Pick<PublicClient, "getBlock" | "estimateMaxPriorityFeePerGas" | "readContract">,
  args: {
    chainId: bigint
    /** The source deployment's withdrawal executor, which the refund runs through. */
    executor: Address
    /** The source token, as the relayer values the refund's payout. An 18-dec dollar token by default. */
    token?: TipTokenPrice
  },
): Promise<FrozenRefundTipQuote> {
  const [block, feeValues, prices, fee] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    estimateL1OperationFeeValues(client),
    readTipPrices(client, { eth: { chainId: args.chainId }, token: args.token }),
    readFrozenRefundFee(client, args.executor),
  ])
  // The relayer covers the two gas-cost words of the executor call, as oxide's quote does.
  const minPayout = tipQuote(prices, {
    gasToCover: FROZEN_REFUND_GAS + 2n * UINT256_EXTRA_CALLDATA_GAS,
    block,
    feeValues,
  })
  return { relayerTip: withTipMargin(minPayout), minPayout, fee }
}
