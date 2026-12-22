import { Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { stablecoinSwapsOffered } from "@obsidion/sdk"
import type { PageChainConfig } from "../page/pageChain"
import type { QueryState } from "../runtime/query"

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

/**
 * Whether a deployment can withdraw as ETH, where `served` reads whether it has an `ethPayoutRail`.
 * `undefined` until that answers; a failed read fails closed.
 */
export function ethPayoutAvailable(
  config: SwapRouteConfig,
  served: QueryState<boolean>,
): boolean | undefined {
  if (config.swapRouteShowcase) return true
  if (!networkHasSwapStack(config.network)) return false
  return served.status === "pending" ? undefined : served.status === "ready" && served.value
}

/**
 * Whether this deployment can run a fresh-address withdrawal: its gas share comes out of the
 * stablecoin withdrawal executor, which swaps only where it pays mainnet DAI on mainnet.
 * `undefined` until the manifest answers; one that cannot be read fails closed.
 */
export function freshAddressAvailable(
  config: Pick<SwapRouteConfig, "swapRouteShowcase">,
  tuple: TupleRead,
): boolean | undefined {
  if (config.swapRouteShowcase) return true
  if (tuple === undefined) return undefined
  return !!tuple && stablecoinSwapsOffered(tuple) && !!tuple.stablecoinWithdrawalSubsidy
}
