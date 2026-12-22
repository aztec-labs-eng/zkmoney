import { Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { stablecoinSwapsOffered } from "@obsidion/sdk"
import type { PageChainConfig } from "../page/pageChain"
import type { QueryState } from "../runtime/query"

export type SwapRouteConfig = Pick<PageChainConfig, "network" | "swapRouteShowcase">

type TupleRead = OxideEnvTuple | null | undefined

export const networkHasSwapStack = (network: Network) =>
  network === Network.MAINNET || network === Network.SANDBOX

export const swapManifestRead = (config: SwapRouteConfig) =>
  !config.swapRouteShowcase && networkHasSwapStack(config.network)

export function ethPayoutAvailable(
  config: SwapRouteConfig,
  served: QueryState<boolean>,
): boolean | undefined {
  if (config.swapRouteShowcase) return true
  if (!networkHasSwapStack(config.network)) return false
  return served.status === "pending" ? undefined : served.status === "ready" && served.value
}

export function freshAddressAvailable(
  config: Pick<SwapRouteConfig, "swapRouteShowcase">,
  tuple: TupleRead,
): boolean | undefined {
  if (config.swapRouteShowcase) return true
  if (tuple === undefined) return undefined
  return !!tuple && stablecoinSwapsOffered(tuple) && !!tuple.stablecoinWithdrawalSubsidy
}
