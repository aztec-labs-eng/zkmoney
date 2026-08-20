/**
 * Types for the deploy entry point and the deployed-contracts.json registry record.
 */

import type { Network } from "@obsidion/core/types"
import { Fr } from "@aztec/aztec.js/fields"

export type NetworkType = Network

/** Options for one deploy run. Everything else (secrets, floats) comes from the environment. */
export interface DeployOptions {
  /** Target network: sandbox, testnet, or mainnet */
  network: NetworkType
  /** Registry slot (e.g. "0.0.3") — also the deploy salt's preimage, so a new slot is a fresh address space */
  version: string
  /** Aztec node URL (default per network) */
  nodeUrl?: string
  /** L1 RPC URL for fee bridging */
  l1RpcUrl?: string
  /** L1 chain ID (default per network) */
  l1ChainId?: number
  /** Admin account secret (default: ADMIN_SECRET_KEY env) */
  adminSecretKey?: Fr
  /**
   * Google OAuth client ID(s) registered as auds in the OidcKeyRegistry. Comma-separated for the
   * common case of one client per application type (iOS for mobile, Web for the web wallet).
   */
  googleClientId?: string
  /** Path to deployed-contracts.json registry file */
  registryPath?: string
  /**
   * Absolute path for the deployment manifest's contracts envelope. Paired with `sourceCommit`:
   * both absent is a ledger-only deploy, both present also emits the envelope the profile
   * publisher merges.
   */
  manifestSlicePath?: string
  /** Commit the profile entry is keyed by; the publisher refuses an envelope from another one. */
  sourceCommit?: string
}

/**
 * Structure for deployed-contracts.json entries
 */
export interface ContractAddressByNetwork {
  testnet: string
  mainnet: string
  sandbox: string
}

export interface ContractAddressAndArtifactHash {
  address: ContractAddressByNetwork
  /**
   * Drift check, per network — a hash describes a DEPLOYMENT, not a contract, so it is scoped
   * exactly like `address`. There is deliberately no flat companion: one would carry whichever
   * network deployed last and let another chain's deployment vouch for this one.
   */
  artifactHashByNetwork?: Partial<Record<NetworkType, string>>
  configHash?: Partial<Record<NetworkType, string>> | string
  policyManifest?: Record<string, unknown>
  /**
   * ClaimFPC only: instances displaced by an oxide portal roll, per network. Each still sponsors
   * the calls its immutable policy pins (the retired generation's token/broadcaster), so clients
   * keep them selectable for cross-generation flows like the intra-rollup migration.
   */
  retired?: Partial<Record<NetworkType, { address: string; policyManifest: unknown }[]>>
}

export interface ContractInfoByVersion {
  [version: string]: {
    [contractName: string]: ContractAddressAndArtifactHash
  }
}
