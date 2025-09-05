import { AUTH_TYPE, EMAIL_REGISTRY_URL, DEFAULT_DECIMALS, USDC_DECIMALS } from "@obsidion/sdk"
import { daiLogo, ethLogo, unknownLogo, usdcLogo, walletLogo } from "src/assets"

export const MNEMONIC = "test test test test test test test test test test test junk"
export const EXPLORER_URL = "https://testnet.aztecscan.xyz/tx-effects/"

// Transaction Toast Constants
export const AUTO_COLLAPSE_TIME = 5000 // 5 seconds
export const AUTO_CLOSE_TIME = 15000 // 15 seconds
export const ANIMATION_TIMEOUT = 1000 // 1 second safety timeout

export const getAuthTypeIdToName = (authTypeId: AUTH_TYPE) => {
  switch (authTypeId) {
    case AUTH_TYPE.WEB_AUTHN:
      return "Passkey"
    case AUTH_TYPE.DEV:
      return "Dev"
    default:
      return "Unknown"
  }
}

export const ASSET_CONSTANTS = {
  WETH: {
    name: "WETH",
    symbol: "WETH",
    color: "blue",
    logo: ethLogo,
    price: 4300.0,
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
