import { AUTH_TYPE, EMAIL_REGISTRY_URL } from "@obsidion/sdk"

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
