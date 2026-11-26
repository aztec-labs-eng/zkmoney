import daiIcon from "../../../assets/deposit/dai.svg"
import usdcIcon from "../../../assets/deposit/USDCToken.svg"
import usdtIcon from "../../../assets/deposit/USDTToken.svg"
import usdsIcon from "../../../assets/deposit/USDSToken.svg"
import testIcon from "../../../assets/deposit/ethereum.webp"

/** The logo a listed symbol shows, on any chain. */
export const ICONS: Record<string, string> = {
  DAI: daiIcon,
  USDC: usdcIcon,
  USDT: usdtIcon,
  USDS: usdsIcon,
}

/** A deposit token's logo: its listed symbol's, else the test token's. */
export const depositTokenIcon = (symbol: string): string => ICONS[symbol] ?? testIcon
