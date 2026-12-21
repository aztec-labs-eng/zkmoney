// hermes-check: skipped until S9 -- ZKM-2271
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import { stablecoinSwapsOffered, type SwapEscrowOutput } from "@obsidion/sdk"
import { tokenName } from "../token/tokenName"

export type WithdrawalReceiveAsset = SwapEscrowOutput

export interface WithdrawalReceiveAssetOption {
  id: WithdrawalReceiveAsset
  symbol: WithdrawalReceiveAsset
  name: string
  direct: boolean
}

/**
 * Output choices for the web withdrawal. USDC and USDT come out of the stablecoin withdrawal executor's swap at
 * release; ETH comes out of the deployment's `MultiStepExecutor` at release, or else oxide's SwapEscrow.
 */
export const WITHDRAWAL_RECEIVE_ASSETS: readonly WithdrawalReceiveAssetOption[] = [
  { id: "DAI", symbol: "DAI", name: tokenName("DAI"), direct: true },
  { id: "USDC", symbol: "USDC", name: tokenName("USDC"), direct: false },
  { id: "USDT", symbol: "USDT", name: tokenName("USDT"), direct: false },
  { id: "ETH", symbol: "ETH", name: tokenName("ETH"), direct: false },
]

/**
 * What a withdrawal lands as until the user picks one. More exchanges credit USDC than DAI, so a
 * withdrawal to an exchange is less likely to arrive as an asset it can't credit. The stablecoin
 * withdrawal executor buys the USDC through Sky's LitePSM, which pays 1 USDC per DAI while its
 * `tout` is zero, and takes the DAI route's fee. Where USDC isn't offered, the flow takes the
 * first asset that is: DAI on Ethereum.
 */
export const DEFAULT_WITHDRAWAL_RECEIVE_ASSET: WithdrawalReceiveAsset = "USDC"

/**
 * The choices to actually offer. USDC and USDT need a stablecoin withdrawal executor that swaps, which only one paying
 * mainnet DAI does. ETH is offered only with the factory whose counterfactual escrow the burn pays, so a deployment
 * whose executor lacks the swap's adapters still has somewhere to burn to; offering the route without one would strand
 * the DAI. Fail closed instead — DAI always works.
 *
 * A bearer cash-out gets no ETH. Its recovery opens to the destination, which may be an address nobody can sign for,
 * and an ETH release misses its fixed floor whenever ETH rises past the buffer before the release (ZKM-2827).
 */
export function withdrawalReceiveAssets(
  tuple: Partial<
    Pick<OxideEnvTuple, "swapEscrowFactoryV2" | "stablecoinWithdrawalExecutor" | "token">
  >,
  { bearer = false }: { bearer?: boolean } = {},
): readonly WithdrawalReceiveAssetOption[] {
  return WITHDRAWAL_RECEIVE_ASSETS.filter((o) => {
    if (o.direct) return true
    if (o.id === "ETH") return !bearer && tuple.swapEscrowFactoryV2 != null
    return stablecoinSwapsOffered(tuple)
  })
}

export function withdrawalReceiveAsset(id: WithdrawalReceiveAsset): WithdrawalReceiveAssetOption {
  const option = WITHDRAWAL_RECEIVE_ASSETS.find((candidate) => candidate.id === id)
  if (!option) throw new WalletError("invariant", `Unknown withdrawal receive asset: ${id}`)
  return option
}
