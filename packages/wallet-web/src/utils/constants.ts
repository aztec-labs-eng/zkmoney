import { AUTH_TYPE } from "@obsidion/sdk"

export const L1_LOKAL_PRIVATE_kEY =
  "ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

export const MNEMONIC = "test test test test test test test test test test test junk"

export const LOCAL_ETH_URL = "http://localhost:8545"

export const ETH_ADDRESS = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
export const DAI_ADDRESS = "0x6b175474e89094c44da98b954eedeac495271d0f"
export const WETH_ADDRESS = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
export const USDC_ADDRESS = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"

// https://etherscan.io/address/0x748de14197922c4ae258c7939c7739f3ff1db573
export const impersonatedL1Addr = "0x748dE14197922c4Ae258c7939C7739f3ff1db573"
export const EXPLORER_URL = "https://testnet.aztecscan.xyz/tx-effects/"

// Transaction Toast Constants
export const AUTO_COLLAPSE_TIME = 5000 // 5 seconds
export const AUTO_CLOSE_TIME = 15000 // 15 seconds
export const ANIMATION_TIMEOUT = 1000 // 1 second safety timeout

// TODO: figure out a way to make this index so that users can create multiple accs with the same secret key and auth module
// export const ACCOUNT_ADDRESS_SALT = 1 // shouldn't be zero

export const COIN_GECKO_API_URL = "https://api.coingecko.com/api/v3"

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
      return "https://registry.obsidion.xyz/email"
    } else {
      throw new Error("Invalid Email Registry URL environment variable")
    }
  }
}
