import { sepolia, mainnet, foundry } from "viem/chains"
import type { Address } from "viem"
import { NETWORK } from "../config"
import { Network, tokenDecimalsForNetwork } from "@obsidion/sdk"
import { logger } from "@obsidion/front-core"

export const WALLETCONNECT_PROJECT_ID = process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID ?? ""

// L1 RPC — single source of truth; device-adjusted (toDeviceUrl) in ../config so
// a physical device reaches the dev machine's LAN IP instead of its own localhost.
export { L1_RPC_URL } from "../config"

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
      logger.warn(`[TARGET_CHAIN] unknown NETWORK "${NETWORK}"; falling back to sepolia`)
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
// `_l1Factory` is the legacy CREATE2 stealth factory on testnet and the
// self-deployed OxideAccountFactory on mainnet — same registry slot, per-network semantics.
export function getL1FactoryAddress(): Address {
  if (!_l1Factory) throw new Error("L1 factory address not loaded yet — call setL1Addresses first")
  return _l1Factory
}
export function isL1AddressesLoaded(): boolean {
  return _l1Token !== null
}

// Token decimals are 18 on every network. Mobile runs one network per process,
// so this bakes the active NETWORK's value once at module load.
export const TOKEN_DECIMALS = tokenDecimalsForNetwork(NETWORK as Network)

/**
 * Called once at app startup after ContractService fetches the registry.
 * `factory` is optional: it is the legacy CREATE2 stealth factory on testnet and
 * the self-deployed OxideAccountFactory on mainnet; absent on sandbox.
 */
export function setL1Addresses(addresses: { token: string; portal: string; factory?: string }) {
  _l1Token = addresses.token as Address
  _l1Portal = addresses.portal as Address
  _l1Factory = addresses.factory ? (addresses.factory as Address) : null
  logger.log(
    `[L1 Addresses] token=${_l1Token}, portal=${_l1Portal}` +
      (_l1Factory ? `, factory=${_l1Factory}` : ""),
  )
}

export const APP_METADATA = {
  name: "zk.money",
  description: "zk.money mobile wallet",
  url: "https://obsidion.xyz",
  icons: ["https://obsidion.xyz/icon.png"],
  redirect: {
    native: "zkmoney://",
  },
}

export const TX_POLL_INTERVAL_MS = 4000
export const TX_CONFIRMATIONS = 1
export const TX_RECEIPT_TIMEOUT_MS = 180_000
