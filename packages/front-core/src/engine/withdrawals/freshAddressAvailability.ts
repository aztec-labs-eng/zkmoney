import { Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { stablecoinSwapsOffered } from "@obsidion/sdk"
import type { PageChainConfig } from "@obsidion/front-core"

/** What a withdrawal route's availability reads of the page config. */
export type SwapRouteConfig = Pick<PageChainConfig, "network" | "swapRouteShowcase">

/** The manifest as read: `undefined` until it answers, `null` when it cannot be read. */
type TupleRead = OxideEnvTuple | null | undefined

/** Testnet has no swap stack; sandbox and mainnet both deploy one. */
export const networkHasSwapStack = (network: Network) =>
  network === Network.MAINNET || network === Network.SANDBOX

/** Whether a swap route's availability waits on the manifest: not under the showcase flag, nor without a swap stack. */
export const swapManifestRead = (config: SwapRouteConfig) =>
  !config.swapRouteShowcase && networkHasSwapStack(config.network)

/** The optional manifest fields a swap escrow's quote or burn reads. */
const SWAP_ESCROW_FIELDS = [
  "swapEscrowFactoryV2",
  "operationExecutor",
  "accountFactory",
  "l2Broadcaster",
  "plainWithdrawalExecutor",
] as const satisfies readonly (keyof OxideEnvTuple)[]

/**
 * Whether this deployment can withdraw as ETH: the burn pays a swap escrow, so the network must
 * carry a swap stack and the manifest must name every contract the quotes and burns read.
 * `undefined` until the manifest answers; one that cannot be read fails closed.
 */
export function swapEscrowAvailable(
  config: SwapRouteConfig,
  tuple: TupleRead,
): boolean | undefined {
  if (config.swapRouteShowcase) return true
  if (!networkHasSwapStack(config.network)) return false
  return tuple === undefined
    ? undefined
    : SWAP_ESCROW_FIELDS.every((field) => !!tuple?.[field]?.trim())
}

/**
 * Whether this deployment can run a fresh-address withdrawal: its gas share comes out of the
 * stablecoin withdrawal executor, which swaps only where it pays mainnet DAI. `undefined` until the
 * manifest answers; one that cannot be read fails closed.
 */
export function freshAddressAvailable(
  config: Pick<SwapRouteConfig, "swapRouteShowcase">,
  tuple: TupleRead,
): boolean | undefined {
  if (config.swapRouteShowcase) return true
  if (tuple === undefined) return undefined
  return !!tuple && stablecoinSwapsOffered(tuple) && !!tuple.stablecoinWithdrawalSubsidy
}

/**
 * Whether the ether.fi route can be offered: both of its outputs ride a swap escrow, so the network
 * must carry a swap stack and the manifest must name the factory and the executor that prices it.
 * `undefined` until the manifest answers; one that cannot be read fails closed.
 */
export function etherfiAvailable(config: SwapRouteConfig, tuple: TupleRead): boolean | undefined {
  if (config.swapRouteShowcase) return true
  if (!networkHasSwapStack(config.network)) return false
  if (tuple === undefined) return undefined
  return !!tuple?.swapEscrowFactoryV2?.trim() && !!tuple?.operationExecutor?.trim()
}
