import { sepolia, mainnet, foundry } from "viem/chains"
import type { Address } from "viem"
import { NETWORK } from "../config"
import { Network, L1_RPC_URL as CORE_L1_RPC_URL } from "@obsidion/sdk"

export const WALLETCONNECT_PROJECT_ID = process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID ?? ""

// L1 RPC — two env vars, picked by network
export const L1_RPC_URL =
  NETWORK === Network.SANDBOX
    ? process.env.EXPO_PUBLIC_L1_RPC_URL_SANDBOX ?? CORE_L1_RPC_URL.LOCAL
    : process.env.EXPO_PUBLIC_L1_RPC_URL_TESTNET ?? ""

/**
 * Pick the viem chain for the active NETWORK. The old ternary
 * `NETWORK === SANDBOX ? foundry : sepolia` silently sent mainnet users to
 * sepolia — this switch surfaces the intent per branch so adding a new
 * network (e.g. a second testnet) is a one-line change and a forgotten
 * case becomes a loud fallback.
 */
function pickTargetChain() {
  switch (NETWORK) {
    case Network.SANDBOX:
      return foundry
    case Network.MAINNET:
      return mainnet
    case Network.TESTNET:
      return sepolia
    default:
      console.warn(`[TARGET_CHAIN] unknown NETWORK "${NETWORK}"; falling back to sepolia`)
      return sepolia
  }
}

export const TARGET_CHAIN = pickTargetChain()

export const MAINNET_CHAIN = mainnet

// L1 contract addresses — loaded from address registry via ContractService at startup.
// Consumers must not access these before setL1Addresses() is called.
let _l1Token: Address | null = null
let _l1Portal: Address | null = null
let _l1Factory: Address | null = null

export function getL1TokenAddress(): Address {
  if (!_l1Token) throw new Error("L1 token address not loaded yet — call setL1Addresses first")
  return _l1Token
}
export function getL1PortalAddress(): Address {
  if (!_l1Portal) throw new Error("L1 portal address not loaded yet — call setL1Addresses first")
  return _l1Portal
}
export function getL1FactoryAddress(): Address {
  if (!_l1Factory) throw new Error("L1 factory address not loaded yet — call setL1Addresses first")
  return _l1Factory
}
export function isL1AddressesLoaded(): boolean {
  return _l1Token !== null
}

export const TOKEN_DECIMALS = 6 // MockERC20 uses 6 decimals (USDC-like)
export const MAINNET_USDC_ADDRESS = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Address

/** Called once at app startup after ContractService fetches the registry. */
export function setL1Addresses(addresses: { token: string; portal: string; factory: string }) {
  _l1Token = addresses.token as Address
  _l1Portal = addresses.portal as Address
  _l1Factory = addresses.factory as Address
  console.log(`[L1 Addresses] token=${_l1Token}, portal=${_l1Portal}, factory=${_l1Factory}`)
}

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
export const TX_RECEIPT_TIMEOUT_MS = 180_000
