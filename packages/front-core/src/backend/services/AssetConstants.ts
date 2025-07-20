import { DEFAULT_DECIMALS, USDC_DECIMALS } from "@obsidion/kernel"
import { daiLogo, ethLogo, unknownLogo, usdcLogo } from "src/assets"

// This should be a function that takes logo from assets that sit in the frontend project

export const ASSET_CONSTANTS = {
  ETH: {
    name: "Ethereum",
    symbol: "ETH",
    color: "blue",
    logo: ethLogo,
    price: 1796.55,
    change: 0.5,
    changeAmount: 8.98,
    decimals: DEFAULT_DECIMALS,
  },
  DAI: {
    name: "Dai",
    symbol: "DAI",
    color: "yellow",
    logo: daiLogo,
    price: 1.0,
    change: 0,
    changeAmount: 0,
    decimals: DEFAULT_DECIMALS,
  },
  USDC: {
    name: "USD Coin",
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
