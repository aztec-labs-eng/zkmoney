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
  /**
   * True once the refund landed on L1. Reads the first CANDIDATE nullifier's spentness
   * (candidate evidence survives landing; the refundable set is empty afterward). No v4
   * object crosses the seam — the check lives entirely in-realm. Boolean out only.
   */
  withdrawalLanded(): Promise<boolean>
  /**
   * Submit the escape-door proof from the stealth EOA (recipient == signer, tip 0). Uses
   * the warm proof cache or re-proves on a cold boot. Returns the L1 tx hash. All proof
   * material stays in-realm; only the hash string crosses the seam.
   */
  submitWithdrawal(l1Recipient: string): Promise<string | null>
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
  /**
   * The MSK-derived stealth EOA private key (0x, 32-byte hex) — the refund recipient and
   * the L1 write signer. A spendable secret: the runtime builds a wallet client from it and
   * never logs it.
   */
  stealthKey: string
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
