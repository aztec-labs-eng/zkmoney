import { DEFAULT_DECIMALS, USDC_DECIMALS } from "@obsidion/sdk"
import { daiLogo, ethLogo, unknownLogo, usdcLogo } from "src/assets"

export const ASSET_CONSTANTS = {
  WETH: {
    name: "WETH",
    symbol: "WETH",
    color: "blue",
    logo: ethLogo,
    price: 1796.55,
    change: 0.5,
    changeAmount: 8.98,
    decimals: DEFAULT_DECIMALS,
  },
  DAI: {
    name: "DAI",
    symbol: "DAI",
    color: "yellow",
    logo: daiLogo,
    price: 1.0,
    change: 0,
    changeAmount: 0,
    decimals: DEFAULT_DECIMALS,
  },
  USDC: {
    name: "USDC",
    symbol: "USDC",
    color: "cyan",
    logo: usdcLogo,
    price: 1.0,
    change: 0,
    changeAmount: 0,
    decimals: USDC_DECIMALS,
  },
  ANY: {
    name: "Unknown",
    symbol: "??",
    color: "gray",
    logo: unknownLogo,
    price: 1.0,
    change: 0,
    changeAmount: 0,
    decimals: DEFAULT_DECIMALS,
  },
}
