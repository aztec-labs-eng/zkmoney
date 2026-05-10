/**
 * Shared types for the on-device bridge-flow stores.
 *
 * Deposit and withdrawal records are disjoint (see
 * `docs/brainstorms/mobile-bridge-local-storage-architecture-requirements.md`
 * R1–R3) — this module hosts withdrawal-specific types and the small set of
 * types that the activity aggregator uses to unify both flows at read time.
 */

import type { QueueStatus } from "@obsidion/sdk"
import type { Address, Hash, Hex } from "viem"

/**
 * Why a withdrawal terminalized in `failed` phase. Distinguishes user-driven
 * cancels from infrastructure failures so the activity-row presenter can pick
 * the right copy (e.g. "Cancelled" vs "Failed redeem — Retry") and the L1
 * redeem retry path can gate on `cancelReason === undefined`.
 *
 * - `before-signing`     — user tapped Cancel before the L2 burn was submitted;
 *                          off-chain prove was aborted via `requestLocalCancel`.
 * - `via-on-chain-race`  — on-chain Cancel race won (`mined-as-replacement`); the
 *                          original L2 burn was fenced via nullifier collision.
 */
export type WithdrawalCancelReason = "before-signing" | "via-on-chain-race"

export type WithdrawalPhase =
  | "submitting" // User tapped Confirm. Pre-mine: no l2TxHash yet. Keyed by localId.
  | "l2_mined" // exit_to_l1_private tx included on L2. l2TxHash + blockNumber known.
  | "awaiting_proven" // POST /withdraw accepted. Relayer is waiting for the L2 block to be proven on L1.
  | "finalizing_l1" // Block proven, relayer is submitting / confirming portal.withdraw() on L1.
  | "done" // L1 tx confirmed. l1TxHash set.
  | "failed" // Terminal failure (schema reject, exhausted retries, or job reported failed).

/**
 * When a withdrawal is in `awaiting_proven` and the real wait has
 * exceeded ~2× the ETA fallback, the bubble subline flips to
 * "Taking longer than usual". The UI toggle is driven by whether
 * `stallStartedAt` is set on the record.
 */
export type WithdrawalProvenance =
  | "deposit-attested" // Recipient is a linked wallet the user previously proved control of by depositing from it.
  | "saved-recipient" // Recipient is an L1 address the user entered manually (arbitrary address flow).

export interface WithdrawalRecord {
  /**
   * Locally-generated stable ID, assigned at the moment the user taps Confirm.
   * Stable local identity and store key for the withdrawal record.
   *
   * Doubles as the queueId-equivalent: `localId` is the cancel router's
   * lookup key for withdraw rows (cf. `cancelPreSubmitByQueueId(localId)`),
   * matching how send rows use `queueId` for `TransactionStorage`. The
   * `wdraw_*` prefix is a debug-readable breadcrumb only — the cancel
   * router resolves row source via the in-memory registry, with a fallback
   * to a `WithdrawalStorage.get(localId)` persisted-row probe. The prefix
   * is NEVER consulted for routing.
   */
  localId: string

  /**
   * Op-id minted at `submit()` so proving-progress stage events
   * (`stage-start`, `cancelled-local`) can correlate to this row before the
   * L2 tx hash is known. Required for the off-chain pre-submit cancel path —
   * legacy rows missing this field cannot be cancelled pre-submit but
   * post-submit on-chain cancel still works via `l2TxHash` lookup.
   */
  operationId?: string

  /**
   * Pre-mine in-flight status mirrored from proving-progress: SIMULATING →
   * PROVING → MINING. Drives the activity-row in-flight bubble copy on the
   * cancel-eligible window. Cleared (or unset) once the row reaches a
   * terminal phase.
   */
  detailedStatus?: QueueStatus

  /**
   * Why a `phase === "failed"` row terminalized. `undefined` for legacy
   * "L1 redeem failed" cases — the existing Retry affordance keys on
   * `cancelReason === undefined`. Set to a non-undefined value only on
   * cancel-driven failures.
   */
  cancelReason?: WithdrawalCancelReason

  /** L2 tx hash of the exit_to_l1_private call (set at `l2_mined` phase). */
  l2TxHash?: Hash

  /** L2 block number containing the exit tx (required by the relayer's /withdraw schema). */
  blockNumber?: number

  /** Destination L1 address (checksummed). */
  recipient: Address

  /** Optional user-provided label; becomes the linked-wallet display name when set. */
  recipientAlias?: string

  /** Whether this recipient is a previously-deposited-from wallet or a user-pasted one. */
  recipientProvenance: WithdrawalProvenance

  /** Decimal token-unit amount string (e.g. "12.5"). */
  amount: string

  /**
   * Raw on-chain amount (bigint serialized as string) that was emitted by
   * the L2 burn — this is what the relayer must pass to `getL2ToL1MessageLeaf`
   * so the recomputed leaf matches the message in the tx. Set at `l2_mined`
   * phase alongside `l2TxHash`/`blockNumber`. Missing on legacy pre-mine records.
   */
  rawAmount?: string

  /** Token ticker for display ("USDC"). */
  tokenSymbol: string

  /** Relayer job ID once POST /withdraw has been accepted. Cleared only via clearAll. */
  jobId?: string

  /** L1 tx hash of the consumed portal.withdraw() call (set at `done` phase). */
  l1TxHash?: Hex

  /** Current phase (see WithdrawalPhase). */
  phase: WithdrawalPhase

  /** Error message when phase === "failed". */
  error?: string

  /** ms epoch when the user tapped Confirm. */
  startTime: number

  /** ms epoch when the record reached a terminal phase (`done` or `failed`). */
  endTime?: number

  /**
   * ms epoch stamped when the tracker first detects the job has been in the
   * awaiting_proven phase longer than 2× the ETA. Drives the "Taking longer
   * than usual" subline. Unset on all other phases.
   */
  stallStartedAt?: number

  /**
   * Provider slug for the destination linked wallet (e.g. "rainbow",
   * "metamask"). The provider scope on counterparty identity
   * `wallet:<provider>:<addressLower>`. Optional for legacy records
   * (pre-bridge.migration.v1); read sites default to "unknown". Withdrawals
   * to user-pasted addresses (no counterparty context) write "unknown".
   */
  walletProvider?: string
}

/** Phases that stop polling and stamp `endTime`. */
export const WITHDRAWAL_TERMINAL_PHASES: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>([
  "done",
  "failed",
])
