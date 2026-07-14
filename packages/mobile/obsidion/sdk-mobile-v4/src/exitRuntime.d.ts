/**
 * Types for the frozen-v4 exit runtime. Deliberately structural/loose — the impl
 * is v4-typed JS that tsc must never follow into (see prover-mobile-v4).
 */

export interface V4ExitEnumeration {
  noteCount: number
  totalAmount: string
}

export interface V4ExitProofMaterial {
  amount: bigint
  proof: Uint8Array
  nullifiers: Array<{ toString(): string }>
  signature: { toString(): string }
}

export interface V4ExitRuntime {
  /** The re-established v4 account address (0x 32-byte hex). */
  accountAddress: string
  /** The frozen registry's AssertedToken L2 address (0x 32-byte hex). */
  l2TokenAddress: string
  getBlockNumber(): Promise<number>
  enumerateFrozenNotes(): Promise<V4ExitEnumeration>
  /** Proves the notes from the last enumerateFrozenNotes to `l1Recipient` (0x, 20 bytes). */
  buildProof(l1Recipient: string): Promise<V4ExitProofMaterial>
}

export interface CreateV4ExitRuntimeArgs {
  /** Frozen v4 node RPC URL. */
  nodeUrl: string
  l1RpcUrl: string
  l1ChainId: number
  /** Generation×network-prefixed PXE store namespace (the frozen v4 store). */
  dataDirectory: string
  /** Account secret key, 0x-prefixed Fr hex. */
  secretKey: string
  /** The account auth provider (passkey in prod, ECDSA in test) — duck-typed across the seam. */
  authProvider: unknown
  /** Oxide manifest enclaveUrl for the frozen deployment. */
  enclaveUrl: string
  /** Frozen L1 portal address (0x, 20 bytes). */
  portalAddress: string
  isTestAccount: boolean
  /** v4 native toolchain + a store opened on the v4 prefix — duck-typed. */
  prover: unknown
  store: unknown
  simulator: unknown
  network: string
  /** Contract-service options routed at the FROZEN band's registries. */
  contractOptions: { addressRegistryURL?: string; artifactRegistryURL?: string; [k: string]: unknown }
  /** The frozen generation's contract-registry slot (e.g. "0.0.2"). */
  contractServiceVersion: string
}

export function createV4ExitRuntime(args: CreateV4ExitRuntimeArgs): Promise<V4ExitRuntime>
