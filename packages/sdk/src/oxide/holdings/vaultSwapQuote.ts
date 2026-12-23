/**
 * Prices a swap as `quoteMove` prices a move: the fee, in the source's shares, and a floor for each
 * step that returns a token, read down the route from what the fee leaves. The simulated route,
 * held to those floors, is what says the swap runs.
 */
import { WalletError } from "@obsidion/core/errors"
import { calculateMultiStepRemainder } from "@obsidion/app-client/executors/multi_step_withdrawal.js"
import type { HoldingRoute } from "./holdingDeployment.js"
import {
  MOVE_BUFFER_BPS,
  SIMULATION_COMMITMENT,
  bufferedMinOut,
  moveFee,
  simulateExecutorRoute,
  tipsExceedAmount,
} from "./moveQuote.js"
import type { QuoteClient } from "./moveQuote.js"
import { withMoveFee } from "./moveRoute.js"
import { assertVaultSwapFits, compileVaultSwap, isDirectVaultSwap } from "./vaultSwapRoute.js"
import type { VaultSwapFloors } from "./vaultSwapRoute.js"

export interface VaultSwapQuote extends VaultSwapFloors {
  /** The burn, in the source's shares. */
  amount: bigint
  /** What the fee jar takes, in the source's shares. */
  fee: bigint
  /** What the route keeps: the amount less the fee. */
  routed: bigint
  /** What the destination vault takes in at the current rates, in its asset. */
  assetOut: bigint
  /** What the destination vault mints at the current rates. */
  expectedOut: bigint
}

/** The floors for `routed` of the source's shares, and what the destination takes and mints now. */
async function readVaultSwapTerms(
  from: HoldingRoute,
  to: HoldingRoute,
  routed: bigint,
): Promise<VaultSwapFloors & { assetOut: bigint; expectedOut: bigint }> {
  const redeemOut = await from.terms.reader.previewRedeem(routed)
  const redeemMinOut = bufferedMinOut(redeemOut, MOVE_BUFFER_BPS.out)
  const deposit = async (assetOut: bigint, assetMinOut: bigint) => {
    const [expectedOut, least] = await Promise.all([
      to.terms.reader.previewDeposit(assetOut),
      to.terms.reader.previewDeposit(assetMinOut),
    ])
    return { assetOut, assetMinOut, expectedOut, minOut: bufferedMinOut(least, MOVE_BUFFER_BPS.in) }
  }
  if (isDirectVaultSwap(from, to)) {
    return { redeemMinOut, baseMinOut: 0n, ...(await deposit(redeemOut, redeemMinOut)) }
  }
  const base = await from.conversion.quote("out", redeemMinOut)
  const [asset, floor] = await Promise.all([
    to.conversion.quote("in", base.out),
    to.conversion.quote("in", base.minOut),
  ])
  return { redeemMinOut, baseMinOut: base.minOut, ...(await deposit(asset.out, floor.minOut)) }
}

/**
 * Quotes a swap of `amount` of `from`'s shares into `to`. Throws `move.routeMismatch` for two
 * vaults no route joins, `config.invalid` for a deployment without a fee jar, `move.routeTooLong`
 * when the route cannot fit `recoveryMemo`, `move.tipsExceedAmount` when the fee leaves nothing,
 * and `move.routeUnread` when a read fails or the simulated route reverts.
 */
export async function quoteVaultSwap(
  client: QuoteClient,
  from: HoldingRoute,
  to: HoldingRoute,
  args: {
    amount: bigint
    /** The memo the burn will carry, which sizes its recovery data. */
    recoveryMemo: Buffer
  },
): Promise<VaultSwapQuote> {
  const { amount } = args
  if (amount <= 0n) throw tipsExceedAmount(amount, 0n)
  assertVaultSwapFits(from, to, args.recoveryMemo)
  const source = from.deployment.held
  try {
    const fee = await moveFee(client, from, "out")
    if (amount <= fee) throw tipsExceedAmount(amount, fee)
    const routed = calculateMultiStepRemainder({
      amount,
      proverTip: 0n,
      relayerTip: 0n,
      feePoolCut: fee,
      fixed: [],
    })
    const { assetOut, expectedOut, ...floors } = await readVaultSwapTerms(from, to, routed)
    const compiled = compileVaultSwap(from, to, {
      ...floors,
      recipientCommitment: SIMULATION_COMMITMENT,
    })
    // The route as the release runs it: the fee's transfer, then the rest, held to its floors.
    await simulateExecutorRoute(
      client,
      from.deployment,
      source,
      withMoveFee(source, fee, compiled.route),
      { executed: amount, relayerTip: 0n },
    )
    return { ...floors, amount, fee, routed, assetOut, expectedOut }
  } catch (error) {
    if (error instanceof WalletError) throw error
    throw new WalletError("move.routeUnread", String(error), { cause: error })
  }
}
