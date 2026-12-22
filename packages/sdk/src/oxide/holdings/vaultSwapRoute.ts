import { WalletError } from "@obsidion/core/errors"
import { adapters, withdrawalRoute } from "@obsidion/l1-contracts/multi_step/index.js"
import type { LaneBuilder, Step } from "@obsidion/l1-contracts/multi_step/index.js"
import { isAddressEqual } from "viem"
import type { Hex } from "viem"
import type { HoldingRoute } from "./holdingDeployment.js"
import { SIZING_MOVE, routeWithdrawal } from "./moveRoute.js"
import type { BuiltMove, CompiledMove, MoveArgs } from "./moveRoute.js"

export interface VaultSwapFloors {
  redeemMinOut: bigint
  baseMinOut: bigint
  assetMinOut: bigint
  minOut: bigint
}

export interface VaultSwapRouteArgs extends VaultSwapFloors {
  recipientCommitment: Hex
}

export const isDirectVaultSwap = (from: HoldingRoute, to: HoldingRoute): boolean =>
  isAddressEqual(from.deployment.held.asset, to.deployment.held.asset)

function assertVaultSwappable(from: HoldingRoute, to: HoldingRoute): void {
  const [a, b] = [from.deployment, to.deployment]
  const refuse = (why: string): never => {
    throw new WalletError("move.routeMismatch", `the vaults cannot swap: ${why}`)
  }
  if (a.chainId !== b.chainId) refuse("they are on different chains")
  if (!isAddressEqual(a.executor, b.executor)) refuse("they run on different executors")
  if (isAddressEqual(a.held.portal, b.held.portal)) refuse("they are one vault")
  if (!isDirectVaultSwap(from, to) && !isAddressEqual(a.base.token, b.base.token))
    refuse("their bases hold different tokens")
}

export function compileVaultSwap(
  from: HoldingRoute,
  to: HoldingRoute,
  args: VaultSwapRouteArgs,
): CompiledMove {
  assertVaultSwappable(from, to)
  const direct = isDirectVaultSwap(from, to)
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

export type VaultSwapArgs = VaultSwapRouteArgs &
  Omit<MoveArgs, "direction" | "minOut" | "conversionMinOut">

export function buildVaultSwap(
  from: HoldingRoute,
  to: HoldingRoute,
  args: VaultSwapArgs,
): BuiltMove {
  return routeWithdrawal(from.deployment.executor, compileVaultSwap(from, to, args), args)
}

export const SIZING_FLOORS: VaultSwapFloors = {
  redeemMinOut: 1n,
  baseMinOut: 1n,
  assetMinOut: 1n,
  minOut: 1n,
}

export function assertVaultSwapFits(
  from: HoldingRoute,
  to: HoldingRoute,
  recoveryMemo: Buffer,
): void {
  buildVaultSwap(from, to, { ...SIZING_MOVE, ...SIZING_FLOORS, recoveryMemo })
}
