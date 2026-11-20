import { Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { stablecoinSwapsOffered } from "@obsidion/sdk"
import { useSession } from "../../session/session"
import { useOxideTuple } from "./useOxideTuple"

/** Testnet has no swap stack; sandbox and mainnet both deploy one. */
export const networkHasSwapStack = (network: Network) =>
  network === Network.MAINNET || network === Network.SANDBOX

/**
 * Preview builds set this so the swap-backed withdrawal screens can be viewed on a network without
 * a swap stack. Their quotes stay unavailable there, so nothing can be confirmed.
 */
export const SWAP_ROUTE_SHOWCASE = import.meta.env.VITE_FRESH_ADDRESS_SHOWCASE === "true"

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
export function useSwapEscrowAvailable(): boolean | undefined {
  const swapStack = networkHasSwapStack(useSession().page.config.network)
  const tuple = useOxideTuple(!SWAP_ROUTE_SHOWCASE && swapStack)
  if (SWAP_ROUTE_SHOWCASE) return true
  if (!swapStack) return false
  return tuple === undefined
    ? undefined
    : SWAP_ESCROW_FIELDS.every((field) => !!tuple?.[field]?.trim())
}

/**
 * Whether this deployment can run a fresh-address withdrawal: its gas share comes out of the
 * stablecoin withdrawal executor, which swaps only where it pays mainnet DAI. `undefined` until the
 * manifest answers; one that cannot be read fails closed.
 */
export function useFreshAddressAvailable(): boolean | undefined {
  const tuple = useOxideTuple(!SWAP_ROUTE_SHOWCASE)
  if (SWAP_ROUTE_SHOWCASE) return true
  if (tuple === undefined) return undefined
  return !!tuple && stablecoinSwapsOffered(tuple) && !!tuple.stablecoinWithdrawalSubsidy
}
