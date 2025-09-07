import { DEFAULT_DECIMALS, USDC_DECIMALS } from "@obsidion/sdk"
import { ASSET_CONSTANTS } from "./constants"

export type FaucetAsset = {
  name: string
  symbol: string
  decimals: number
  amount: string
}

export const faucetAssets: FaucetAsset[] = [
  {
    name: "WETH",
    symbol: "WETH",
    decimals: DEFAULT_DECIMALS,
    amount: "3",
  },
  {
    name: "DAI",
    symbol: "DAI",
    decimals: 9,
    amount: "1000",
  },
  {
    name: "USDC",
    symbol: "USDC",
    decimals: USDC_DECIMALS,
    amount: "1000",
  },
]

// Helper function to get logo for a token symbol
export function getLogoForSymbol(symbol: string): string {
  if (symbol === "WETH") return ASSET_CONSTANTS.WETH.logo
  if (symbol === "DAI") return ASSET_CONSTANTS.DAI.logo
  if (symbol === "USDC") return ASSET_CONSTANTS.USDC.logo
  return ASSET_CONSTANTS.ANY.logo
}

// Helper function to get price for a token symbol
export function getPriceForSymbol(symbol: string): number {
  if (symbol === "WETH") return ASSET_CONSTANTS.WETH.price
  if (symbol === "DAI") return ASSET_CONSTANTS.DAI.price
  if (symbol === "USDC") return ASSET_CONSTANTS.USDC.price
  return ASSET_CONSTANTS.ANY.price
}
