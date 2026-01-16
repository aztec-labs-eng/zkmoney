import { EMAIL_REGISTRY_URL } from "@obsidion/sdk"

const DEV = "development"
const PROD = "production"

export const ENV = import.meta.env.VITE_ENV
export const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID
export const useHardcodedArtifact = import.meta.env.VITE_USE_HARDCODED_ARTIFACT === "true"
export const useLocalArtifactForToken = import.meta.env.VITE_USE_LOCAL_ARTIFACT_FOR_TOKEN === "true"
export const useHardcodedAddresses = import.meta.env.VITE_USE_HARDCODED_ADDRESSES === "true"
export const UNDER_MAINTENANCE = import.meta.env.VITE_UNDER_MAINTENANCE === "true"

// feels like this is better to remain here for security reasons
// instead of being replaced with window.location.hostname
export function getWalletURL() {
  if (import.meta.env.VITE_WALLET_URL) {
    return import.meta.env.VITE_WALLET_URL
  } else {
    if (ENV === DEV) {
      return "http://localhost:5173"
    } else if (ENV === PROD) {
      return "https://app.obsidion.xyz"
    } else {
      throw new Error("Invalid Wallet URL environment variable")
    }
  }
}

export function getEmailRegistryURL(): string {
  if (import.meta.env.VITE_EMAIL_REGISTRY_URL) {
    return import.meta.env.VITE_EMAIL_REGISTRY_URL
  } else {
    if (ENV === DEV) {
      return "http://localhost:5010/email"
    } else if (ENV === PROD) {
      return EMAIL_REGISTRY_URL
    } else {
      throw new Error("Invalid Email Registry URL environment variable")
    }
  }
}
