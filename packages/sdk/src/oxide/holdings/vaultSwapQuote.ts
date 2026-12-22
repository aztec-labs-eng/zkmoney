import { WalletError } from "@obsidion/core/errors"
import { calculateMultiStepRemainder } from "@obsidion/app-client/executors/multi_step_withdrawal.js"
import type { RelayerTipEstimate } from "../tip/l1OperationQuote.js"
import type { EthUsdSource } from "../tip/tipQuote.js"
import type { HoldingRoute } from "./holdingDeployment.js"
import {
  MOVE_BUFFER_BPS,
  SIMULATION_COMMITMENT,
  bufferedMinOut,
  routeTip,
  simulateExecutorRoute,
  tipsExceedAmount,
  vaultShareTipPrice,
} from "./moveQuote.js"
import type { QuoteClient } from "./moveQuote.js"
import { MOVE_FEE_POOL_CUT } from "./moveRoute.js"
import {
  SIZING_FLOORS,
  assertVaultSwapFits,
  compileVaultSwap,
  isDirectVaultSwap,
} from "./vaultSwapRoute.js"
import type { VaultSwapFloors } from "./vaultSwapRoute.js"

export interface VaultSwapQuote extends VaultSwapFloors, RelayerTipEstimate {
  amount: bigint
  routed: bigint
  assetOut: bigint
  expectedOut: bigint
  routeGas: bigint
}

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

export async function quoteVaultSwap(
  client: QuoteClient,
  from: HoldingRoute,
  to: HoldingRoute,
  args: {
    amount: bigint
    eth: EthUsdSource
    recoveryMemo: Buffer
  },
): Promise<VaultSwapQuote> {
  const { amount } = args
  if (amount <= 0n) throw tipsExceedAmount(amount, 0n)
  assertVaultSwapFits(from, to, args.recoveryMemo)
  const source = { portal: from.deployment.held.portal, token: from.deployment.held.token }
  const simulate = (floors: VaultSwapFloors, run: { executed: bigint; relayerTip: bigint }) =>
    simulateExecutorRoute(
      client,
      from.deployment,
      source,
      compileVaultSwap(from, to, { ...floors, recipientCommitment: SIMULATION_COMMITMENT }).route,
      run,
    )
  try {
    const tip = await routeTip(client, args.eth, await vaultShareTipPrice(client, from), () =>
      simulate(SIZING_FLOORS, { executed: amount / 2n + 1n, relayerTip: 1n }),
    )
    const { relayerTip } = tip
    if (amount <= relayerTip) throw tipsExceedAmount(amount, relayerTip)
    const routed = calculateMultiStepRemainder({
      amount,
      proverTip: 0n,
      relayerTip,
      feePoolCut: MOVE_FEE_POOL_CUT.amount,
      fixed: [],
    })
    const { assetOut, expectedOut, ...floors } = await readVaultSwapTerms(from, to, routed)
    await simulate(floors, { executed: amount, relayerTip })
    return {
      ...floors,
      amount,
      routed,
      assetOut,
      expectedOut,
      ...tip,
    }
  } catch (error) {
    if (error instanceof WalletError) throw error
    throw new WalletError("move.routeUnread", String(error), { cause: error })
  }
}
