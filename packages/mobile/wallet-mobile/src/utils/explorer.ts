/**
 * Block-explorer URL helpers.
 *
 * Historically each flow hardcoded its own explorer base (e.g. the withdraw
 * flow used `https://etherscan.io/tx/` regardless of network, while the
 * deposit flow used `sepolia.etherscan.io`). On testnet this gave withdraw
 * users dead Etherscan links, and on mainnet it would send deposit users to
 * the wrong network. Consolidate both L1 and L2 bases here so every flow
 * routes through the same NETWORK-aware resolver.
 */

import { AZTEC_NODE_URL, L1_RPC_URL, Network } from "@obsidion/sdk"
import { NETWORK } from "../config"

type NetworkKind = Network | string

/**
 * Return the L1 block explorer tx base URL (with trailing `/tx/`) for the
 * given network. Defaults to sepolia when the network is unknown — safer
 * than silently routing to mainnet for an unrecognized environment.
 */
export function l1ExplorerTxBase(network: NetworkKind = NETWORK): string {
  switch (network) {
    case Network.MAINNET:
      return "https://etherscan.io/tx/"
    case Network.SANDBOX:
      // No public explorer for local anvil; callers should gate display on
      // isSandbox(). Returning an obviously-fake prefix keeps the call
      // site simple and makes broken links loud.
      return `${L1_RPC_URL.LOCAL}/tx/`
    case Network.TESTNET:
    default:
      return "https://sepolia.etherscan.io/tx/"
  }
}

/** Return the L1 explorer URL for a given tx hash. */
export function l1ExplorerTxUrl(txHash: string, network: NetworkKind = NETWORK): string {
  return `${l1ExplorerTxBase(network)}${txHash}`
}

/** Return the L2 (Aztec) explorer tx-effects base URL. */
export function l2ExplorerTxEffectsBase(network: NetworkKind = NETWORK): string {
  switch (network) {
    case Network.MAINNET:
      return "https://aztecscan.xyz/tx-effects/"
    case Network.SANDBOX:
      return `${AZTEC_NODE_URL}/tx-effects/`
    case Network.TESTNET:
    default:
      return "https://testnet.aztecscan.xyz/tx-effects/"
  }
}

/** Return the L2 (Aztec) explorer URL for a given tx hash. */
export function l2ExplorerTxUrl(txHash: string, network: NetworkKind = NETWORK): string {
  return `${l2ExplorerTxEffectsBase(network)}${txHash}`
}

/** True when no meaningful public explorer exists for this network. */
export function isSandbox(network: NetworkKind = NETWORK): boolean {
  return network === Network.SANDBOX
}
