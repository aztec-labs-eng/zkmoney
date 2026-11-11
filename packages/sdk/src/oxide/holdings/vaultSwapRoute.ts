// Spike (Phase 6): one withdrawal that moves a vault's shares into another vault. The source's
// steps out run first, then the destination's steps in, on the executor both vaults share.
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { WalletError } from "@obsidion/core/errors"
import {
  adapters,
  decodeMultiStepPayload,
  withdrawalRoute,
} from "@oxide/l1-contracts/multi_step/index.js"
import type { LaneBuilder, Step } from "@oxide/l1-contracts/multi_step/index.js"
import { buildMultiStepWithdrawal } from "@oxide/oxide-client/executors/multi_step_withdrawal.js"
import { isAddressEqual } from "viem"
import type { Hex } from "viem"
import { withdrawalRecoveryChunks } from "../withdrawal/plainWithdrawal.js"
import type { HoldingRoute } from "./holdingDeployment.js"
import { MOVE_FEE_POOL_CUT } from "./moveRoute.js"
import type { BuiltMove, CompiledMove, MoveArgs } from "./moveRoute.js"

export interface VaultSwapRouteArgs {
  /** The least the source's redeem returns, in its vault's asset. */
  redeemMinOut: bigint
  /** The least the source's conversion returns, in the base's token. */
  baseMinOut: bigint
  /** The least the destination's conversion returns, in its vault's asset. */
  assetMinOut: bigint
  /** The least the destination's deposit mints, in its shares: the floor of what lands. */
  minOut: bigint
  /** Opens to the account that claims the deposit at the destination's held portal. */
  recipientCommitment: Hex
  /**
   * Redeem into the shared asset and deposit it, with neither conversion. Only for two vaults of
   * one asset; `baseMinOut` and `assetMinOut` are then unused.
   */
  direct?: boolean
}

/** Throws `move.routeMismatch` unless one executor on one chain can run both vaults' steps. */
function assertVaultSwappable(from: HoldingRoute, to: HoldingRoute, direct: boolean): void {
  const [a, b] = [from.deployment, to.deployment]
  const refuse = (why: string): never => {
    throw new WalletError("move.routeMismatch", `the vaults cannot swap: ${why}`)
  }
  if (a.chainId !== b.chainId) refuse("they are on different chains")
  if (!isAddressEqual(a.executor, b.executor)) refuse("they run on different executors")
  if (isAddressEqual(a.held.portal, b.held.portal)) refuse("they are one vault")
  if (direct) {
    if (!isAddressEqual(a.held.asset, b.held.asset)) refuse("they hold different assets")
  } else if (!isAddressEqual(a.base.token, b.base.token)) {
    refuse("their bases hold different tokens")
  }
}

/**
 * A swap's route: the source's shares, less the relayer tip, redeemed and converted to the base's
 * token, converted and deposited into the destination vault, and its shares deposited into the
 * destination's held portal. Throws as oxide's builders do, and `move.routeMismatch` for two vaults
 * no one route joins.
 */
export function compileVaultSwap(
  from: HoldingRoute,
  to: HoldingRoute,
  args: VaultSwapRouteArgs,
): CompiledMove {
  const { direct = false } = args
  assertVaultSwappable(from, to, direct)
  const { portalDeposit } = adapters({
    chainId: to.deployment.chainId,
    configs: { portalDeposit: { address: to.deployment.portalDepositAdapter } },
  })
  const steps = [
    ...from.terms.steps("out", args.redeemMinOut),
    ...(direct ? [] : from.conversion.steps("out", args.baseMinOut)),
    ...(direct ? [] : to.conversion.steps("in", args.assetMinOut)),
    ...to.terms.steps("in", args.minOut),
  ]
  const { held } = to.deployment
  const end = portalDeposit.deposit({
    portal: { address: held.portal, asset: held.token },
    recipientCommitment: args.recipientCommitment,
  })
  const route = withdrawalRoute({ token: from.deployment.held.token }).remainder((lane) =>
    steps.reduce((built: LaneBuilder, step: Step) => built.step(step), lane).end(end),
  )
  const calls = [...steps, end].map((step) => ({ target: step.adapter, call: step.fn }))
  return { route, calls }
}

export type VaultSwapArgs = VaultSwapRouteArgs & Omit<MoveArgs, "direction" | "conversionMinOut">

/**
 * The withdrawal of a swap: a burn of the source's shares that pays the executor. It does not
 * hold `recoveryChunks` to the cap a sponsored withdrawal is budgeted at; its caller does.
 */
export function buildVaultSwap(
  from: HoldingRoute,
  to: HoldingRoute,
  args: VaultSwapArgs,
): BuiltMove {
  const { route, calls } = compileVaultSwap(from, to, args)
  const { operation } = buildMultiStepWithdrawal({
    from: args.from,
    executor: EthAddress.fromString(from.deployment.executor),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: args.relayerTip,
    feePoolCut: MOVE_FEE_POOL_CUT,
    compiledRoute: route,
    recoveryAccount: EthAddress.fromString(args.recovery.account),
    recoverySalt: args.recovery.salt,
    recoveryMemo: args.recoveryMemo,
  })
  return {
    operation,
    payload: decodeMultiStepPayload(operation.userPayload),
    calls,
    recoveryChunks: withdrawalRecoveryChunks(operation),
  }
}
