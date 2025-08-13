import { AUTH_TYPE, EMAIL_REGISTRY_URL, DEFAULT_DECIMALS, USDC_DECIMALS } from "@obsidion/sdk"
import { daiLogo, ethLogo, unknownLogo, usdcLogo } from "src/assets"

export const MNEMONIC = "test test test test test test test test test test test junk"
export const EXPLORER_URL = "https://testnet.aztecscan.xyz/tx-effects/"

// Transaction Toast Constants
export const AUTO_COLLAPSE_TIME = 5000 // 5 seconds
export const AUTO_CLOSE_TIME = 15000 // 15 seconds
export const ANIMATION_TIMEOUT = 1000 // 1 second safety timeout

const DEV = "development"
const PROD = "production"

// feels like this is better to remain here for security reasons
// instead of being replaced with window.location.hostname
export function getWalletURL() {
  if (import.meta.env.VITE_WALLET_URL) {
    return import.meta.env.VITE_WALLET_URL
  } else {
    if (import.meta.env.VITE_ENV === DEV) {
      return "http://localhost:5173"
    } else if (import.meta.env.VITE_ENV === PROD) {
      return "https://app.obsidion.xyz"
    } else {
      throw new Error("Invalid Wallet URL environment variable")
    }
  }
}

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

export function getEmailRegistryURL(): string {
  if (import.meta.env.VITE_EMAIL_REGISTRY_URL) {
    return import.meta.env.VITE_EMAIL_REGISTRY_URL
  } else {
    if (import.meta.env.VITE_ENV === DEV) {
      return "http://localhost:5010/email"
    } else if (import.meta.env.VITE_ENV === PROD) {
      return EMAIL_REGISTRY_URL
    } else {
      throw new Error("Invalid Email Registry URL environment variable")
    }
  }
}

export const ASSET_CONSTANTS = {
  WETH: {
    name: "WETH",
    symbol: "WETH",
    color: "blue",
    logo: ethLogo,
    price: 3800.0,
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
