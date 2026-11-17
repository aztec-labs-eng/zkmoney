import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  offeredWithdrawalAssets,
  WITHDRAWAL_ASSETS,
  withdrawalAsset,
  type WithdrawalAsset,
} from "@obsidion/front-core"
import type { SwapEscrowOutput } from "@obsidion/sdk"
import daiIcon from "../../assets/deposit/dai.svg"
import usdcIcon from "../../assets/deposit/USDCToken.svg"
import usdtIcon from "../../assets/deposit/USDTToken.svg"
import ethIcon from "../../assets/deposit/ethereum.webp"
import brandCopy from "../../ui/brand/brand.copy"
import { CoinIcon } from "../../ui/CoinIcon/CoinIcon"
import type { TransferAsset } from "../../ui/TransferWidget/TransferWidget"
import { tokenName } from "../token/tokenName"

export type WithdrawalReceiveAsset = SwapEscrowOutput

export interface WithdrawalReceiveAssetOption extends WithdrawalAsset {
  symbol: WithdrawalReceiveAsset
  name: string
  icon: string
}

const ICONS: Record<WithdrawalReceiveAsset, string> = {
  DAI: daiIcon,
  USDC: usdcIcon,
  USDT: usdtIcon,
  ETH: ethIcon,
}

/** Output choices for the web withdrawal, each with its name and icon. */
export const WITHDRAWAL_RECEIVE_ASSETS: readonly WithdrawalReceiveAssetOption[] =
  WITHDRAWAL_ASSETS.map((asset) => ({
    ...asset,
    symbol: asset.id,
    name: tokenName(asset.id),
    icon: ICONS[asset.id],
  }))

/** The choices to actually offer on `tuple`'s deployment. */
export function withdrawalReceiveAssets(
  tuple: Pick<OxideEnvTuple, "swapEscrowFactoryV2">,
): readonly WithdrawalReceiveAssetOption[] {
  return offeredWithdrawalAssets(tuple, WITHDRAWAL_RECEIVE_ASSETS)
}

export function withdrawalReceiveAsset(id: WithdrawalReceiveAsset): WithdrawalReceiveAssetOption {
  return withdrawalAsset(id, WITHDRAWAL_RECEIVE_ASSETS)
}

/** Main Account's DAI as a side of the transfer widget. */
export function mainTransferAsset(): TransferAsset {
  return {
    icon: <CoinIcon token={withdrawalReceiveAsset("DAI")} size={32} badge="brand" />,
    symbol: "DAI",
    detail: brandCopy.name,
  }
}
