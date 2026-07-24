/**
 * Mobile v4-stack deps (U1/U4). Adapt the device's v4 proving surface — built at
 * the MigrationMount wiring from sdk-mobile-v4 — into the version-agnostic
 * `V4StackDeps` that `makeV4GenerationStack` consumes. The only logic here is the
 * proof-material → ExitBundleResult DTO mapping and the native-toolchain guard;
 * the heavy v4/@oxide proving lives behind the injected `MobileV4Prover`, so this
 * module stays free of @aztec/* imports and unit-tests against a mock.
 */
import type {
  ExitBundleRequest,
  ExitBundleResult,
  FrozenNotesEnumeration,
} from "@obsidion/core/types"
import type { V4StackDeps } from "@obsidion/front-core"

// The exit-bundle IPC wire version the front-core codec (exitBundleCodec.ts) and
// golden vector pin. getGenerationStack's fail-closed codec rejects any other
// value, so results must carry it. Equals @obsidion/core's EXIT_BUNDLE_PROTOCOL_VERSION;
// inlined (not imported) per the codec's dependency-free copy-portability convention.
const WIRE_PROTOCOL_VERSION = 4

/**
 * Broadcast calls per v5 exit transaction: the account entrypoint's 5-slot AppPayload minus the
 * sponsor-FPC fee call the wallet merges into slot 0. The test-account fee path uses no app call
 * (5 slots free), but sizing to 4 covers both. Lives here rather than in the broadcast module so
 * the batch-filling step can import it without pulling the generation artifact loader.
 */
export const MAX_EXIT_CALLS_PER_TX = 4

/**
 * One exit unit's outcome, as reported across the seam (strings/booleans only).
 * `key` is "account" for the account unit, the paylink row's create txHash for escrows,
 * `sipaAddress:leafIndex` for deposit units.
 */
export interface MobileV4UnitOutcome {
  key: string
  kind: "account" | "escrow" | "deposit"
  outcome: "exited" | "empty"
  /** Deposit units only: why an "empty" outcome masked a candidate (benign already-claimed). */
  reason?: "already-claimed" | "transient"
  /** Candidate-sum in raw base units (survives landing). */
  amount: string
  landed: boolean
}

/** Raw proof material from the device's v4 prover, pre-DTO. */
export interface MobileV4ProofMaterial {
  /** Exited amount (sum of note amounts). */
  amount: bigint
  /** UltraHonk proof bytes. */
  proof: Uint8Array
  /** Spent-note nullifiers; each stringifies to 0x 32-byte hex. */
  nullifiers: Array<{ toString(): string }>
  /** TEE ECDSA co-signature; stringifies to 0x hex. */
  signature: { toString(): string }
}

/**
 * One L1 operation, ready to broadcast: a `Pool.processWithdrawals` call for a single
 * `(unitKey, batch)`. Hex and structural data only — no v4 object crosses the seam.
 */
export interface MobileV4ExitPayload {
  unitKey: string
  /** Index of the note-slice, from on-chain spentness — not a retry counter. */
  batch: number
  /** The Atlatl Pool: the only caller the frozen portal accepts a withdrawal from. */
  target: string
  /** The portal's underlying ERC20, from which the executor is paid. */
  payoutToken: string
  /** ABI-encoded `Pool.processWithdrawals(...)`, 0x hex. */
  calldata: string
  /** This batch's nullifiers, 0x hex — the evidence a later pass reads spentness against. */
  nullifiers: string[]
  /** Refunded amount for this batch, raw base units as a decimal string. */
  amount: string
}

/** What the caller already has in flight, so the seam does not re-select it. */
export interface MobileV4PayloadRequest {
  /** Units with an operation in `broadcast` state; they yield nothing this pass. */
  skipUnitKeys?: string[]
  /** Re-prove an exact persisted batch instead of selecting a fresh slice. */
  rebuild?: { unitKey: string; batch: number; nullifiers: string[] } | null
}

/**
 * The device-side v4 proving surface. Built at the MigrationMount wiring from
 * sdk-mobile-v4 (v4 node + MigrationService + @oxide/refund-proof) and injected,
 * so this module and its consumers never import the v4 snapshot directly.
 * `enumerateFrozenNotes` and `buildProof` close over the account context.
 */
export interface MobileV4Prover {
  /** Frozen chain tip = freeze block. */
  getBlockNumber(): Promise<number>
  /** Optional: sync the frozen PXE up to `block`. */
  syncToBlock?(block: number): Promise<void>
  /** The account's exitable frozen notes as the aggregate DTO. */
  enumerateFrozenNotes(): Promise<FrozenNotesEnumeration>
  /** Build the escape-door proof + TEE co-signature (real UltraHonk). */
  buildProof(request: ExitBundleRequest): Promise<MobileV4ProofMaterial>
  /**
   * True once EVERY nonempty exit unit's refund landed on L1 (per-unit first-candidate
   * spentness). Reconcile-before-submit guard — reads candidate evidence that survives
   * landing. Boolean out (no v4 object crosses the seam; the runtime keeps all Fr internal).
   */
  withdrawalLanded(): Promise<boolean>
  /** Per-unit outcomes with live landed evidence — drives the migrated row flips. */
  unitOutcomes(): Promise<MobileV4UnitOutcome[]>
  /**
   * The next L1-operation payload for a not-yet-landed batch, or null when none remain — the
   * caller's signal that everything for this round has been broadcast.
   *
   * One payload per call: the caller fills its per-tx batch by invoking this repeatedly with an
   * accumulating skip set, so proving stays lazy — only payloads that will be broadcast this
   * round are built, and no v4 TEE work or single-use SIPA resolution is spent on a payload
   * that gets discarded. The recipient is resolved fresh per payload rather than reused from
   * boot, since a resolved SIPA address is single-use; each operation therefore binds its own
   * freshly-gated address.
   */
  nextExitPayload(request?: MobileV4PayloadRequest): Promise<MobileV4ExitPayload | null>
  /**
   * Are ALL of these nullifiers spent on L1? Batch-level evidence: the unit-level landed check
   * is true only when every candidate is spent, so it cannot say whether one batch executed.
   */
  nullifiersSpent(nullifiers: string[]): Promise<boolean>
  /** Is the native v4 proving backend loaded in this build? */
  isProvingAvailable(): boolean
}

const to0xHex = (bytes: Uint8Array): string =>
  "0x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")

export function makeMobileV4StackDeps(
  prover: MobileV4Prover,
  opts: { rollupVersion: number; now?: () => number },
): V4StackDeps {
  const now = opts.now ?? (() => Date.now())
  return {
    rollupVersion: opts.rollupVersion,
    getBlockNumber: () => prover.getBlockNumber(),
    ...(prover.syncToBlock ? { syncToBlock: (b: number) => prover.syncToBlock!(b) } : {}),
    enumerateFrozenNotes: () => prover.enumerateFrozenNotes(),
    async buildExitProof(request: ExitBundleRequest): Promise<ExitBundleResult> {
      if (!prover.isProvingAvailable()) {
        throw new Error(
          "v4 native proving backend unavailable: the symbol-namespaced v4 bb/acvm forks are not " +
            "packaged in this build (see generation-versioning U6). Escape proofs need them.",
        )
      }
      const start = now()
      const m = await prover.buildProof(request)
      return {
        protocolVersion: WIRE_PROTOCOL_VERSION,
        type: "exit-result",
        amount: m.amount.toString(),
        proof: to0xHex(m.proof),
        nullifiers: m.nullifiers.map((n) => n.toString()),
        teeSignature: m.signature.toString(),
        // Clamp: a backward wall-clock step makes this negative, and the
        // fail-closed codec (asCount rejects < 0) would then discard the proof.
        provingMs: Math.max(0, Math.round(now() - start)),
      }
    },
  }
}
