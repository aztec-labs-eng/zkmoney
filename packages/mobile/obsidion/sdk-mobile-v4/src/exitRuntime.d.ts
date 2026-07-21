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

/**
 * One exit unit's post-enumeration outcome. `key` is "account" for the account unit, the
 * paylink row's create txHash for escrows, `sipaAddress:leafIndex` for deposits. `amount`
 * is the unit's candidate sum (raw base units, survives landing). `exited` means exitable
 * value was found; `empty` means none (v5-era paylink, pre-freeze spend, nothing to
 * migrate) — or, with `reason: "already-claimed"`, a deposit whose claim nullifier is in
 * the frozen tree (benign: masked empty everywhere, the reason only rides the DTO).
 */
export interface V4ExitUnitOutcome {
  key: string
  kind: "account" | "escrow" | "deposit"
  outcome: "exited" | "empty"
  reason?: "already-claimed" | "transient"
  amount: string
  landed: boolean
}

/**
 * One stored paylink's raw row material — parsed and key-derived entirely in-realm.
 * `link` and `taggingSecret` are spendable secrets: the runtime never logs them.
 */
export interface V4PaylinkDescriptor {
  link: string
  taggingSecret: string
  /** The row's create txHash — the unit key reported back through unitOutcomes. */
  txHash: string
}

/**
 * One swept-deposit exit candidate — hex/decimal strings from the host's front-core
 * enumeration (depositExitCandidates); the runtime re-mints every field in-realm.
 * `messageSecret`/`messageKey` are spendable secrets: never logged, and the unit is
 * identified as `sipaAddress:messageLeafIndex` only.
 */
export interface V4DepositCandidateDescriptor {
  sipaAddress: string
  /** Fr hex — spendable secret. */
  messageSecret: string
  /** Fr hex — spendable secret. */
  messageKey: string
  /** Decimal string. */
  messageLeafIndex: string
  /** The sweep's NET amount, decimal string. */
  amount: string
  /** Fr hex per level — the unprocessed flavor's L1 inbox membership proof. */
  inboxSiblingPath: string[]
}

export interface V4ExitRuntime {
  /** The re-established v4 account address (0x 32-byte hex). */
  accountAddress: string
  /** The frozen registry's AssertedToken L2 address (0x 32-byte hex). */
  l2TokenAddress: string
  getBlockNumber(): Promise<number>
  /** Enumerates every exit unit (account + escrows); totals are the refundable sets'. */
  enumerateFrozenNotes(): Promise<V4ExitEnumeration>
  /**
   * Proves every un-landed unit for `l1Recipient` (0x, 20 bytes). Returns the aggregate
   * amount with the first proven unit's material (observability DTO only, not the submit
   * cache — per-unit proofs stay cached in-realm).
   */
  buildProof(l1Recipient: string): Promise<V4ExitProofMaterial>
  /**
   * True once EVERY nonempty unit's refund landed on L1. Per-unit first-CANDIDATE
   * nullifier spentness (candidate evidence survives landing; the refundable set is
   * empty afterward). No v4 object crosses the seam. Boolean out only.
   */
  withdrawalLanded(): Promise<boolean>
  /** Per-unit outcomes with live landed evidence — drives the migrated row flips. */
  unitOutcomes(): Promise<V4ExitUnitOutcome[]>
  /**
   * Submit each un-landed unit's escape-door proof from the stealth EOA (tip 0,
   * recipient = the bound SIPA address). Landed units are skipped (checked before any
   * re-prove). Returns the last submitted L1 tx hash, or null when all were landed.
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
  /** Stored paylink rows to exit as escrow units (decode-gated by the wiring layer). */
  paylinkDescriptors?: V4PaylinkDescriptor[]
  /** Swept-deposit candidates to exit as deposit units (host-enumerated). */
  depositCandidates?: V4DepositCandidateDescriptor[]
  /**
   * Persistent KV for anchor-state witness responses. The node prunes the freeze anchor's
   * world state within hours of the freeze; witnesses fetched while it is still servable
   * are cached here so later proving runs survive the pruning.
   */
  witnessCache?: {
    getItem(key: string): Promise<string | null>
    setItem(key: string, value: string): Promise<void>
  }
}

export function createV4ExitRuntime(args: CreateV4ExitRuntimeArgs): Promise<V4ExitRuntime>
