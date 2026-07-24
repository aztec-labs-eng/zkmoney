/**
 * Types for the frozen-v4 exit runtime. Deliberately structural/loose — the impl
 * is v4-typed JS that tsc must never follow into (see prover-mobile-v4).
 */

export interface V4ExitEnumeration {
  /** Refundable notes across the note units, plus one per deposit unit. */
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
 * migrate) — or a masked unit whose reason rides the DTO: `"already-claimed"` for a deposit
 * whose claim nullifier is in the frozen tree (benign), `"transient"` for a deposit or
 * escrow whose unit build failed (retryable by the host's bounded-attempts tally).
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
  /**
   * Replace the descriptor sets ahead of a re-enumeration — the runtime outlives a single
   * drive, so a retry must not enumerate the boot-time snapshot.
   */
  setDescriptors(
    paylinkDescriptors: V4PaylinkDescriptor[],
    depositCandidates: V4DepositCandidateDescriptor[],
  ): void
  /** Enumerates every exit unit (account + escrows + deposits); totals are the exitable sets'. */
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
   * The next L1-operation payload for a not-yet-landed batch, or null when none remain.
   * One per call: the caller fills its per-transaction batch by calling repeatedly with an
   * accumulating skip set, so proving stays lazy — eager proving would waste v4 TEE work and
   * single-use SIPA resolutions on discarded payloads.
   *
   * Batch sequencing belongs to the caller — broadcast state is v5-side record data this realm
   * cannot see, and an in-flight batch's notes are still unspent. `skipUnitKeys` names units
   * with a live operation; `rebuild` re-proves an exact persisted nullifier set instead of
   * re-slicing. Hex/structural data only; no v4 object crosses the seam.
   */
  nextExitPayload(args: {
    l1Recipient: string
    skipUnitKeys?: string[]
    rebuild?: { unitKey: string; batch: number; nullifiers: string[] } | null
  }): Promise<V4ExitPayload | null>
  /** Are ALL of these nullifiers (0x hex) spent on L1? Batch-level landed evidence. */
  nullifiersSpent(nullifiers: string[]): Promise<boolean>
}

/** One `Pool.processWithdrawals` call for a single `(unitKey, batch)`, ready to broadcast. */
export interface V4ExitPayload {
  unitKey: string
  /** Index of the note-slice being refunded, derived from on-chain spentness — not a retry counter. */
  batch: number
  /** The Atlatl Pool (the portal's `POOL` immutable) — the only authorised `processWithdrawal` caller. */
  target: string
  /** The portal's underlying ERC20, from which the executor is paid. */
  payoutToken: string
  /** ABI-encoded `Pool.processWithdrawals(...)`, 0x hex. */
  calldata: string
  /** This batch's nullifiers, 0x hex — the evidence a later pass reads spentness against. */
  nullifiers: string[]
  /** Refunded amount for this batch, decimal string. */
  amount: string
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
   * Exit-flow SubsidyManager bound to this portal — a required `Pool.processWithdrawals`
   * argument that pays the executor, since a migration exit tips zero. Required by
   * `nextExitPayload`; distinct from the deposit-flow manager on the oxide manifest tuple.
   */
  exitSubsidyManager?: string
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
