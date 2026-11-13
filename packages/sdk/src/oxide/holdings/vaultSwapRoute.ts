// A swap: one withdrawal that moves a vault's shares into another vault. The source's steps out
// run first, then the destination's steps in, on the executor both vaults share.
import { WalletError } from "@obsidion/core/errors"
import { adapters } from "@oxide/l1-contracts/multi_step/index.js"
import type { Step, UniswapV3Path } from "@oxide/l1-contracts/multi_step/index.js"
import { isAddressEqual } from "viem"
import type { Address, Hex } from "viem"
import { hopsBack, uniswapPath } from "./conversion.js"
import type { ConversionLeg } from "./conversion.js"
import type { CheckedSwapHop, HoldingRoute } from "./holdingDeployment.js"
import { SIZING_MOVE, routeWithdrawal } from "./moveRoute.js"
import type { BuiltMove, CompiledMove, MoveArgs } from "./moveRoute.js"
import { SIZING_TIP_LANE, laneRoute, needsTipLane } from "./tipLane.js"
import type { TipLane } from "./tipLane.js"

/** A swap's floors, one per step that returns a token. */
export interface VaultSwapFloors {
  /** The least the source's redeem returns, in its vault's asset. */
  redeemMinOut: bigint
  /** The least the source's conversion returns, in the base's token; 0 on a direct or joined swap. */
  baseMinOut: bigint
  /**
   * The least the destination's deposit takes in, in its vault's asset: what its conversion or the
   * joined swap returns, or on a direct swap what the redeem returns.
   */
  assetMinOut: bigint
  /** The least the destination's deposit mints, in its shares: the floor of what lands. */
  minOut: bigint
}

export interface VaultSwapRouteArgs extends VaultSwapFloors {
  /** Opens to the account that claims the deposit at the destination's held portal. */
  recipientCommitment: Hex
  /**
   * The joined path the floors were quoted on, one of `vaultSwapPaths`. Without it a joined swap
   * takes the first.
   */
  path?: UniswapV3Path
  /** The quote's lane, which a swap out of a spot holding pays its relayer through, and only it. */
  tipLane?: TipLane
}

/**
 * Whether the two vaults hold one asset, so the redeem's asset goes straight into the deposit and
 * both conversions are skipped.
 */
export const isDirectVaultSwap = (from: HoldingRoute, to: HoldingRoute): boolean =>
  isAddressEqual(from.deployment.held.asset, to.deployment.held.asset)

/** A holding's leg: its conversion's, else its asset with no hops. */
const legOf = ({ conversion, deployment }: HoldingRoute): Omit<ConversionLeg, "adapter"> =>
  conversion.leg ?? { stable: deployment.held.asset, path: [] }

/** `hops` from `tokenIn` with every cycle cut: a token seen twice keeps only its first visit. */
function withoutCycles(tokenIn: Address, hops: readonly CheckedSwapHop[]): CheckedSwapHop[] {
  const kept: CheckedSwapHop[] = []
  for (const hop of hops) {
    const visit = [tokenIn, ...kept.map((k) => k.token)].findIndex((token) =>
      isAddressEqual(token, hop.token),
    )
    if (visit >= 0) kept.length = visit
    else kept.push(hop)
  }
  return kept
}

/** The Uniswap V3 adapter a joined swap runs on: either leg's, as both share an executor. */
const joinAdapter = (from: HoldingRoute, to: HoldingRoute): Address | undefined =>
  (from.conversion.leg ?? to.conversion.leg)?.adapter

/**
 * The Uniswap V3 paths that join `from`'s asset to `to`'s without stopping in the base: through the
 * stable token both legs share, then a direct pool either spot side lists in `pairs`. Empty when
 * none joins them, or the two hold one asset.
 */
export function vaultSwapPaths(from: HoldingRoute, to: HoldingRoute): UniswapV3Path[] {
  const [a, b] = [from.deployment.held.asset, to.deployment.held.asset]
  if (isAddressEqual(a, b) || !joinAdapter(from, to)) return []
  const [out, into] = [legOf(from), legOf(to)]
  const joined = isAddressEqual(out.stable, into.stable)
    ? [withoutCycles(a, [...hopsBack(out), ...into.path])]
    : []
  const pairs = [
    ...(from.deployment.spot?.pairs ?? []).filter((hop) => isAddressEqual(hop.token, b)),
    ...(to.deployment.spot?.pairs ?? [])
      .filter((hop) => isAddressEqual(hop.token, a))
      .map((hop) => ({ fee: hop.fee, token: b })),
  ].map((hop) => [hop])
  const paths = [...joined, ...pairs].filter((hops) => hops.length > 0)
  const unique = paths.filter((hops, i) => paths.findIndex((other) => sameHops(other, hops)) === i)
  return unique.map((hops) => uniswapPath(a, hops))
}

const sameHops = (x: readonly CheckedSwapHop[], y: readonly CheckedSwapHop[]) =>
  x.length === y.length &&
  x.every((hop, i) => hop.fee === y[i]!.fee && isAddressEqual(hop.token, y[i]!.token))

/** Throws `move.routeMismatch` unless one executor on one chain can run both vaults' steps. */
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

/**
 * A swap's route: the source's shares, less the relayer tip or the tip lane, redeemed, converted
 * to the base's token and on to the destination vault's asset, deposited into the destination
 * vault, and its shares deposited into the destination's held portal. Both conversions are skipped
 * when the vaults share an asset, and replaced by one swap on a joined path when `vaultSwapPaths`
 * has one. Throws as `laneRoute` and oxide's builders do, and `move.routeMismatch` for two vaults
 * no one route joins.
 */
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
  const path = direct ? undefined : args.path ?? vaultSwapPaths(from, to)[0]
  const steps = [
    ...from.terms.steps("out", args.redeemMinOut),
    ...conversionSteps(from, to, direct, path, args),
    ...to.terms.steps("in", args.minOut),
  ]
  const { held } = to.deployment
  const end = portalDeposit.deposit({
    portal: { address: held.portal, asset: held.token },
    recipientCommitment: args.recipientCommitment,
  })
  const needed = needsTipLane(from, "out")
  return laneRoute(from, needed, from.deployment.held.token, args.tipLane, steps, end)
}

/** The steps between the redeem and the deposit: none, one joined swap, or both conversions. */
function conversionSteps(
  from: HoldingRoute,
  to: HoldingRoute,
  direct: boolean,
  path: UniswapV3Path | undefined,
  args: VaultSwapFloors,
): Step[] {
  if (direct) return []
  if (path) return [joinSwap(from, to).exactIn({ path, minOut: args.assetMinOut })]
  return [
    ...from.conversion.steps("out", args.baseMinOut),
    ...to.conversion.steps("in", args.assetMinOut),
  ]
}

/** The Uniswap V3 adapter a joined swap runs on. Throws `move.routeMismatch` when neither has one. */
export function joinSwap(from: HoldingRoute, to: HoldingRoute) {
  const address = joinAdapter(from, to)
  if (!address)
    throw new WalletError("move.routeMismatch", "no Uniswap V3 adapter joins the vaults")
  return adapters({ chainId: to.deployment.chainId, configs: { uniswapV3: { address } } }).uniswapV3
}

export type VaultSwapArgs = VaultSwapRouteArgs &
  Omit<MoveArgs, "direction" | "minOut" | "conversionMinOut">

/**
 * The withdrawal of a swap: a burn of the source's shares that pays the executor. Throws as
 * `compileVaultSwap` does, and `move.routeTooLong` when its recovery data takes more than a move's.
 */
export function buildVaultSwap(
  from: HoldingRoute,
  to: HoldingRoute,
  args: VaultSwapArgs,
): BuiltMove {
  return routeWithdrawal(from.deployment.executor, compileVaultSwap(from, to, args), args)
}

/** Floors no amount falls below, which size a swap and never revert its route. */
export const SIZING_FLOORS: VaultSwapFloors = {
  redeemMinOut: 1n,
  baseMinOut: 1n,
  assetMinOut: 1n,
  minOut: 1n,
}

/**
 * Throws as `buildVaultSwap` does when a swap from `from` into `to` with `recoveryMemo`, and its
 * tip lane when it needs one, cannot, on any of its joined paths.
 */
export function assertVaultSwapFits(
  from: HoldingRoute,
  to: HoldingRoute,
  recoveryMemo: Buffer,
): void {
  const paths = vaultSwapPaths(from, to)
  const tipLane = needsTipLane(from, "out") ? SIZING_TIP_LANE : undefined
  for (const path of paths.length > 0 ? paths : [undefined]) {
    const floors = { ...SIZING_FLOORS, path, ...(tipLane && { tipLane }) }
    buildVaultSwap(from, to, { ...SIZING_MOVE, ...floors, recoveryMemo })
  }
}
