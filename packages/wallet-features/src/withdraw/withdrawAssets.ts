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

export const WITHDRAWAL_RECEIVE_ASSETS: readonly WithdrawalReceiveAssetOption[] = [
  { id: "DAI", symbol: "DAI", name: tokenName("DAI"), direct: true },
  { id: "USDC", symbol: "USDC", name: tokenName("USDC"), direct: false },
  { id: "USDT", symbol: "USDT", name: tokenName("USDT"), direct: false },
  { id: "ETH", symbol: "ETH", name: tokenName("ETH"), direct: false },
]

export const DEFAULT_WITHDRAWAL_RECEIVE_ASSET: WithdrawalReceiveAsset = "USDC"

export function withdrawalReceiveAssets(
  tuple: Partial<Pick<OxideEnvTuple, "chainId" | "stablecoinWithdrawalExecutor" | "token">>,
  { bearer = false, ethPayout = false }: { bearer?: boolean; ethPayout?: boolean } = {},
): readonly WithdrawalReceiveAssetOption[] {
  return WITHDRAWAL_RECEIVE_ASSETS.filter((o) => {
    if (o.direct) return true
    if (o.id === "ETH") return !bearer && ethPayout
    return stablecoinSwapsOffered(tuple)
  })
}

export function withdrawalReceiveAsset(id: WithdrawalReceiveAsset): WithdrawalReceiveAssetOption {
  const option = WITHDRAWAL_RECEIVE_ASSETS.find((candidate) => candidate.id === id)
  if (!option) throw new WalletError("invariant", `Unknown withdrawal receive asset: ${id}`)
  return option
}
