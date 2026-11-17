/**
 * The assets a withdrawal can pay out. DAI lands directly; the others route through oxide's
 * SwapEscrow.
 */
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { SwapEscrowOutput } from "@obsidion/sdk"

/** One output choice; `direct` lands the burn itself, with no swap. */
export interface WithdrawalAsset {
  id: SwapEscrowOutput
  direct: boolean
}

/** Output choices for a withdrawal, in the order they are offered. */
export const WITHDRAWAL_ASSETS: readonly WithdrawalAsset[] = [
  { id: "DAI", direct: true },
  { id: "USDC", direct: false },
  { id: "USDT", direct: false },
  { id: "ETH", direct: false },
]

/**
 * The choices of `assets` to actually offer. A swap route needs the factory whose counterfactual
 * escrow the burn pays; without it there is nowhere to burn to, so offering the route would strand
 * the DAI. Fail closed instead — DAI always works.
 */
export function offeredWithdrawalAssets<A extends WithdrawalAsset>(
  tuple: Pick<OxideEnvTuple, "swapEscrowFactoryV2">,
  assets: readonly A[],
): readonly A[] {
  const swapReady = tuple.swapEscrowFactoryV2 != null
  return swapReady ? assets : assets.filter((o) => o.direct)
}

/** The choice of `assets` for `id`. */
export function withdrawalAsset<A extends WithdrawalAsset>(
  id: SwapEscrowOutput,
  assets: readonly A[],
): A {
  const option = assets.find((candidate) => candidate.id === id)
  if (!option) throw new WalletError("invariant", `Unknown withdrawal receive asset: ${id}`)
  return option
}
