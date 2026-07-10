import { DEFAULT_DECIMALS, tokenDecimalsForNetwork, type Network } from "@obsidion/sdk"
import { unknownLogo, usdcLogo, walletLogo } from "src/assets"

export const EXPLORER_URL = "https://testnet.aztecscan.xyz/tx-effects/"

// Transaction Toast Constants
export const AUTO_COLLAPSE_TIME = 5000 // 5 seconds
export const AUTO_CLOSE_TIME = 15000 // 15 seconds
export const ANIMATION_TIMEOUT = 1000 // 1 second safety timeout

// USDC decimals are per-network (sandbox 18 / testnet 6), so the asset table
// can't be a static const — callers resolve it with their network. The named
// return type keeps `keyof` typing at consumer sites.
export const resolveAssetConstants = (network: Network) => ({
  USDC: {
    name: "USDC",
    symbol: "USDC",
    color: "cyan",
    logo: usdcLogo,
    price: 1.0,
    change: 0,
    changeAmount: 0,
    decimals: tokenDecimalsForNetwork(network),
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
})

export type AssetConstants = ReturnType<typeof resolveAssetConstants>

/**
 * Gets the wallet logo URL in a platform-agnostic way
 * For web: returns a public URL path
 * For mobile: returns the imported asset reference
 */
export const getWalletLogoUrl = (): string => {
  // Check if we're in a React Native environment
  if (typeof window === "undefined" || !window.location) {
    // We're in React Native, return the imported asset
    return walletLogo as string
  }

  // We're in a web environment, return the public URL
  return window.location.origin + "/wallet-logo.png"
}
