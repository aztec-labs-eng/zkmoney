// Spike (Phase 6): prices a swap as `quoteMove` prices a move. One relayer tip, in the source's
// shares, and a floor for each leg, read down the route from what the tip leaves.
import { WalletError } from "@obsidion/core/errors"
import { checkedMultiStepRemainder } from "@oxide/oxide-client/executors/multi_step_withdrawal.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  estimateL1OperationFeeValues,
} from "@oxide/oxide-client/l1_operation_quote.js"
import { zeroHash } from "viem"
import type { PublicClient } from "viem"
import { readTipPrices, tipQuote, withTipMargin } from "../tip/tipQuote.js"
import type { EthUsdSource } from "../tip/tipQuote.js"
import type { HoldingRoute } from "./holdingDeployment.js"
import {
  MOVE_BUFFER_BPS,
  RELEASE_GAS_WITHOUT_ROUTE,
  bufferedMinOut,
  simulateExecutorRoute,
  tipsExceedAmount,
  vaultShareTipPrice,
} from "./moveQuote.js"
import { MOVE_FEE_POOL_CUT } from "./moveRoute.js"
import { compileVaultSwap } from "./vaultSwapRoute.js"
import type { VaultSwapRouteArgs } from "./vaultSwapRoute.js"

export interface VaultSwapQuote extends Omit<VaultSwapRouteArgs, "recipientCommitment"> {
  /** The burn, in the source's shares. */
  amount: bigint
  relayerTip: bigint
  /** What the route keeps: the amount less the tip. */
  routed: bigint
  /** What the destination vault mints at the current rates. */
  expectedOut: bigint
  /** Gas the simulated route used, within `gasUsed`. */
  routeGas: bigint
  /** The gas the tip pays for: a release's measured gas plus the route's. */
  gasUsed: bigint
}

type QuoteClient = Pick<
  PublicClient,
  "getBlock" | "estimateMaxPriorityFeePerGas" | "simulateBlocks" | "readContract"
>

type Floors = Omit<VaultSwapRouteArgs, "recipientCommitment">

/** Each leg's floor for `routed` of the source's shares, and what the destination mints now. */
async function readVaultSwapTerms(
  from: HoldingRoute,
  to: HoldingRoute,
  routed: bigint,
  direct: boolean,
): Promise<Floors & { expectedOut: bigint }> {
  const redeemOut = await from.terms.reader.previewRedeem(routed)
  const redeemMinOut = bufferedMinOut(redeemOut, MOVE_BUFFER_BPS.out)
  const deposit = async (expected: bigint, floor: bigint) => {
    const [expectedOut, least] = await Promise.all([
      to.terms.reader.previewDeposit(expected),
      to.terms.reader.previewDeposit(floor),
    ])
    return { expectedOut, minOut: bufferedMinOut(least, MOVE_BUFFER_BPS.in) }
  }
  if (direct) {
    const shares = await deposit(redeemOut, redeemMinOut)
    return { redeemMinOut, baseMinOut: 0n, assetMinOut: 0n, direct, ...shares }
  }
  const base = await from.conversion.quote("out", redeemMinOut)
  const [asset, assetFloor] = await Promise.all([
    to.conversion.quote("in", base.out),
    to.conversion.quote("in", base.minOut),
  ])
  const shares = await deposit(asset.out, assetFloor.minOut)
  return {
    redeemMinOut,
    baseMinOut: base.minOut,
    assetMinOut: assetFloor.minOut,
    direct,
    ...shares,
  }
}

/**
 * Quotes a swap of `amount` of `from`'s shares into `to`. Throws `move.tipsExceedAmount` when the
 * tip leaves nothing and `move.routeUnread` when a read fails or the simulated route reverts.
 */
export async function quoteVaultSwap(
  client: QuoteClient,
  from: HoldingRoute,
  to: HoldingRoute,
  args: { amount: bigint; eth: EthUsdSource; direct?: boolean },
): Promise<VaultSwapQuote> {
  const { amount, direct = false } = args
  const source = { portal: from.deployment.held.portal, token: from.deployment.held.token }
  const simulate = (floors: Floors, run: { executed: bigint; relayerTip: bigint }) =>
    simulateExecutorRoute(
      client,
      from.deployment,
      source,
      compileVaultSwap(from, to, { ...floors, recipientCommitment: SIMULATION_COMMITMENT }).route,
      run,
    )
  try {
    const [block, feeValues, prices, routeGas] = await Promise.all([
      client.getBlock({ blockTag: "latest" }),
      estimateL1OperationFeeValues(client),
      readTipPrices(client, { eth: args.eth, token: await vaultShareTipPrice(client, from) }),
      // The route's gas does not depend on its amount: half of it is an amount the route gets.
      simulate(
        { redeemMinOut: 1n, baseMinOut: 1n, assetMinOut: 1n, minOut: 1n, direct },
        { executed: amount / 2n + 1n, relayerTip: 1n },
      ),
    ])
    const gasUsed = RELEASE_GAS_WITHOUT_ROUTE + routeGas
    const relayerTip = withTipMargin(
      tipQuote(prices, { gasToCover: gasUsed + 2n * UINT256_EXTRA_CALLDATA_GAS, block, feeValues }),
    )
    if (amount <= relayerTip) throw tipsExceedAmount(amount, relayerTip)
    const routed = checkedMultiStepRemainder({
      amount,
      proverTip: 0n,
      relayerTip,
      feePoolCut: MOVE_FEE_POOL_CUT.amount,
      fixed: [],
    })
    const terms = await readVaultSwapTerms(from, to, routed, direct)
    const { expectedOut, ...floors } = terms
    // The route as the release runs it, held to its floors.
    await simulate(floors, { executed: amount, relayerTip })
    return { ...floors, amount, relayerTip, routed, expectedOut, routeGas, gasUsed }
  } catch (error) {
    if (error instanceof WalletError) throw error
    throw new WalletError("move.routeUnread", String(error), { cause: error })
  }
}

/** The simulation opens no commitment; it only needs to be nonzero and field-sized. */
const SIMULATION_COMMITMENT = `0x00${"5a".repeat(31)}` as const satisfies typeof zeroHash
