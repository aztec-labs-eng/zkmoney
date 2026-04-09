import { sepolia, mainnet } from "viem/chains"
import type { Address } from "viem"

export const WALLETCONNECT_PROJECT_ID = process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID ?? ""

export const SEPOLIA_RPC_URL = process.env.EXPO_PUBLIC_SEPOLIA_RPC_URL ?? ""

export const TARGET_CHAIN = sepolia

export const MAINNET_CHAIN = mainnet

// Deployed Sepolia contract addresses
export const MOCK_ERC20_ADDRESS = "0x441cba663f55f0fc1280a58ae92d6120d2a99ed8" as Address
export const TOKEN_PORTAL_ADDRESS = "0x0b6da55060b5905626617612293a4550e6df26e6" as Address
export const STEALTH_FACTORY_ADDRESS = "0x635f237e666eb910b9aad22abd04e919f5e624f5" as Address
export const TOKEN_DECIMALS = 6 // MockERC20 uses 6 decimals (USDC-like)
export const MAINNET_USDC_ADDRESS = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Address

// Legacy mock deposit address (replaced by ENS gateway stealth addresses)
export const MOCK_DEPOSIT_ADDRESS = (process.env.EXPO_PUBLIC_DEPOSIT_ADDRESS ??
  "0x2A3Ce312571612d2ca3A05F4AB5f6AbEde266271") as Address

export const APP_METADATA = {
  name: "Obsidion",
  description: "Obsidion Mobile Wallet",
  url: "https://obsidion.xyz",
  icons: ["https://obsidion.xyz/icon.png"],
  redirect: {
    native: "wallet-mobile://",
  },
}

export const TX_POLL_INTERVAL_MS = 4000
export const TX_CONFIRMATIONS = 1
