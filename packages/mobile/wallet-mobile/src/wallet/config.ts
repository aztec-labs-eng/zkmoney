import { sepolia, mainnet, foundry } from "viem/chains"
import type { Address } from "viem"
import { NETWORK } from "../config"

export const WALLETCONNECT_PROJECT_ID = process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID ?? ""

// L1 RPC — two env vars, picked by network
export const L1_RPC_URL =
  NETWORK === "sandbox"
    ? (process.env.EXPO_PUBLIC_L1_RPC_LOCAL ?? "http://localhost:8545")
    : (process.env.EXPO_PUBLIC_SEPOLIA_RPC_URL ?? "")

// Kept for backward compat — consumers should migrate to L1_RPC_URL
export const SEPOLIA_RPC_URL = L1_RPC_URL

export const TARGET_CHAIN = NETWORK === "sandbox" ? foundry : sepolia

export const MAINNET_CHAIN = mainnet

// L1 contract addresses — Sepolia defaults, overwritten by ContractService.getL1Addresses() at runtime
export let MOCK_ERC20_ADDRESS = "0x441cba663f55f0fc1280a58ae92d6120d2a99ed8" as Address
export let TOKEN_PORTAL_ADDRESS = "0x0b6da55060b5905626617612293a4550e6df26e6" as Address
export let STEALTH_FACTORY_ADDRESS = "0x635f237e666eb910b9aad22abd04e919f5e624f5" as Address
export const TOKEN_DECIMALS = 6 // MockERC20 uses 6 decimals (USDC-like)
export const MAINNET_USDC_ADDRESS = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Address

/** Called once at app startup after ContractService fetches the registry. */
export function setL1Addresses(addresses: { token: string; portal: string; factory: string }) {
  MOCK_ERC20_ADDRESS = addresses.token as Address
  TOKEN_PORTAL_ADDRESS = addresses.portal as Address
  STEALTH_FACTORY_ADDRESS = addresses.factory as Address
}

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
