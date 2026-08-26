import type { SwapOnWithdrawOutput } from "@obsidion/sdk"
import daiIcon from "../../assets/deposit/dai.svg"
import usdcIcon from "../../assets/deposit/USDCToken.svg"
import usdtIcon from "../../assets/deposit/USDTToken.svg"
import ethIcon from "../../assets/deposit/ethereum.webp"

export type WithdrawalReceiveAsset = "DAI" | SwapOnWithdrawOutput

export interface WithdrawalReceiveAssetOption {
  id: WithdrawalReceiveAsset
  symbol: WithdrawalReceiveAsset
  name: string
  icon: string
  direct: boolean
}

/** Display-only choices for the web withdrawal scaffold; transaction routing is not wired yet. */
export const WITHDRAWAL_RECEIVE_ASSETS: readonly WithdrawalReceiveAssetOption[] = [
  { id: "DAI", symbol: "DAI", name: "Dai (direct)", icon: daiIcon, direct: true },
  { id: "USDC", symbol: "USDC", name: "USD Coin", icon: usdcIcon, direct: false },
  { id: "USDT", symbol: "USDT", name: "Tether", icon: usdtIcon, direct: false },
  { id: "ETH", symbol: "ETH", name: "Ether", icon: ethIcon, direct: false },
]

export function withdrawalReceiveAsset(id: WithdrawalReceiveAsset): WithdrawalReceiveAssetOption {
  const option = WITHDRAWAL_RECEIVE_ASSETS.find((candidate) => candidate.id === id)
  if (!option) throw new Error(`Unknown withdrawal receive asset: ${id}`)
  return option
}
