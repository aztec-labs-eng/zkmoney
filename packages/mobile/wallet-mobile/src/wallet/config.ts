import { sepolia, mainnet, foundry } from "viem/chains"
import type { Address } from "viem"
import { NETWORK } from "../config"
import { ContractService, Network, tokenDecimalsForNetwork } from "@obsidion/sdk"
import { logger } from "@/utils/logger"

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

// L1 contract addresses — from the address registry via ContractService.
// setL1Addresses() is a boot fast-path, not a precondition: the getters pull
// from the live ContractService singleton on first use, so no consumer depends
// on which boot path ran first (the v4 path installs its own service via
// adoptInstance, the v5 path constructs one in ContractServiceProvider).
let _l1Token: Address | null = null
let _l1Portal: Address | null = null
let _l1Factory: Address | null = null

// Single in-flight fetch: concurrent first-callers await one registry read.
let _l1Loading: Promise<void> | null = null

async function ensureL1Addresses(): Promise<void> {
  if (_l1Token) return
  // getInstance() throws when nothing has booted a ContractService — a genuine
  // called-before-boot bug, so let it surface rather than resolve to null.
  if (!_l1Loading) {
    _l1Loading = ContractService.getInstance()
      .getL1Addresses()
      .then(setL1Addresses)
      .finally(() => {
        _l1Loading = null
      })
  }
  await _l1Loading
}

export async function getL1TokenAddress(): Promise<Address> {
  await ensureL1Addresses()
  return _l1Token!
}
export async function getL1PortalAddress(): Promise<Address> {
  await ensureL1Addresses()
  return _l1Portal!
}
// `_l1Factory` is the legacy CREATE2 stealth factory on testnet and the
// self-deployed OxideAccountFactory on mainnet — same registry slot, per-network
// semantics. Absent on sandbox, so this stays fail-loud rather than handing back null.
export async function getL1FactoryAddress(): Promise<Address> {
  await ensureL1Addresses()
  if (!_l1Factory) throw new Error(`L1 factory address is not configured for network ${NETWORK}`)
  return _l1Factory
}
export function isL1AddressesLoaded(): boolean {
  return _l1Token !== null
}

// Token decimals are 18 on every network. Mobile runs one network per process,
// so this bakes the active NETWORK's value once at module load.
export const TOKEN_DECIMALS = tokenDecimalsForNetwork(NETWORK as Network)

/**
 * Boot fast-path: seeds the addresses so the first getter call skips the fetch.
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
