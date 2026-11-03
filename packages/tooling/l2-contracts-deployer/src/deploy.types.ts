/**
 * Types for the deploy entry point.
 */

import type { Network } from "@obsidion/core/types"
import type { Fr } from "@aztec-labs/aztec.js/fields"

export type NetworkType = Network

/** Options for one deploy run. Everything else (secrets, floats) comes from the environment. */
export interface DeployOptions {
  /** Target network: sandbox, testnet, or mainnet */
  network: NetworkType
  /** Deployment slot (e.g. "0.0.3") — the deploy salt's preimage, so a new slot is a fresh address space */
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
  /**
   * Absolute path for the deployment manifest's contracts envelope. Paired with `sourceCommit`:
   * both absent is a chain-only deploy (the on-chain inventory is the record), both present also
   * emits the envelope the profile publisher merges.
   */
  manifestSlicePath?: string
  /** Commit the profile entry is keyed by; the publisher refuses an envelope from another one. */
  sourceCommit?: string
}
