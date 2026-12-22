import daiIcon from "../../../assets/deposit/dai.svg"
import usdcIcon from "../../../assets/deposit/USDCToken.svg"
import usdtIcon from "../../../assets/deposit/USDTToken.svg"
import usdsIcon from "../../../assets/deposit/USDSToken.svg"
import testIcon from "../../../assets/deposit/ethereum.webp"

export const ICONS: Record<string, string> = {
  DAI: daiIcon,
  USDC: usdcIcon,
  USDT: usdtIcon,
  USDS: usdsIcon,
}

export const depositTokenIcon = (symbol: string): string => ICONS[symbol] ?? testIcon
