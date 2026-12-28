import daiIcon from "../../../assets/deposit/dai.svg"
import usdcIcon from "../../../assets/deposit/USDCToken.svg"
import usdtIcon from "../../../assets/deposit/USDTToken.svg"
import ethIcon from "../../../assets/deposit/ethereum.webp"
import flowCopy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"
import { CoinIcon } from "../../parts/CoinIcon/CoinIcon"
import type { TransferAsset } from "../../parts/TransferWidget/TransferWidget"
import {
  withdrawalReceiveAsset,
  type WithdrawalReceiveAsset,
} from "@obsidion/wallet-features/withdraw/withdrawAssets"

const RECEIVE_ASSET_ICONS: Readonly<Record<WithdrawalReceiveAsset, string>> = {
  DAI: daiIcon,
  USDC: usdcIcon,
  USDT: usdtIcon,
  ETH: ethIcon,
}

/** The logo of a withdrawal's receive asset. */
export const receiveAssetIcon = (id: WithdrawalReceiveAsset): string =>
  RECEIVE_ASSET_ICONS[withdrawalReceiveAsset(id).id]

/** Wallet's DAI as a side of the transfer widget. */
export function mainTransferAsset(): TransferAsset {
  return {
    icon: <CoinIcon token={{ icon: receiveAssetIcon("DAI") }} size={32} badge="brand" />,
    symbol: "DAI",
    detail: flowCopy.source.wallet,
  }
}
