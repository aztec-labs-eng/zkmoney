/**
 * PendingRegistrationStore — the persisted state machine behind deposit-gated tag registration
 * (registration-fee.md: registration by deposit).
 *
 * One record per predicted L1 account, created before the deposit address is shown and closed when
 * the Registry confirms the name (or the name is lost). Custody is "the L1 deposit landed and was
 * swept", not a bundler receipt: the record tracks the registration SIPA the sender funds and the
 * deposit/sweep bookmarks, and a relayer (or the self-custody router) does the on-chain sweep.
 *
 * The record holds NO bearer material: the NameClaim, the consent signature, and the fee waiver are
 * never persisted — they are re-derivable (consentSig, deterministic in the master secret) or
 * re-requestable (the NameClaim, re-issued by the claim server), so the record stays valid in plain
 * (unencrypted) storage on every platform. Writes are strict: a failed adapter write rejects the
 * mutation so the machine never proceeds believing a bookmark is durable when it is not.
 *
 * Singleton + IStorageAdapter pattern over the RecordStorage kernel (mirrors SIPADepositStore).
 */

import type { Hex } from "viem"

import type { IStorageAdapter } from "../../storages/adapter"
import { RecordStorage } from "../bridge/RecordStorage"

export type PendingRegistrationPhase =
  | "awaiting_deposit" // SIPA derived + NameClaim obtained + broadcast; waiting for the sender's L1 deposit
  | "funded" // a deposit at/above the registration floor was seen at the SIPA; waiting for the relayer sweep
  // 4337 optimistic-claim rail (the web onboarding flow; oxideRegistrationLegacy machine):
  | "claiming" // record stamped before the first backend call; no op signed yet — the legacy tick re-drives a crash here through its re-sign branch
  | "submitted" // an op was signed and its POST attempted; the attempt/hash fields say how far it got
  | "confirmed" // Registry resolves the name to our account. Terminal.
  | "failed_taken" // name race lost to another claimant. Terminal.
  | "failed_terminal" // abandoned, or a terminal failure. Terminal.

/** UI projection of the record: what the badge surfaces render. */
export type RegistrationUiState = "none" | "pending" | "escalated" | "failed"

/** The public P-256 key the original session included — pinned by value so a resumed rebuild is identical. */
export interface PendingRegistrationR1Key {
  qx: Hex
  qy: Hex
}

/** 4337 rail: locally-derived op hash stamped BEFORE every bundle POST — the pollable bookmark for a lost response. */
export interface PendingRegistrationAttempt {
  userOpHash: Hex
  /** ms epoch of the POST attempt; drives the submit window while the attempt is outstanding. */
  attemptedAt: number
}

export interface PendingRegistrationRecord {
  /** Predicted L1 OxideAccount (the record's `owner`; canonical key, lowercased on store). */
  account: string
  /** Bare tag ("alice"). */
  tag: string
  /** Wire nameHash the Registry keys on. */
  nameHash: Hex
  /** The L2 address recorded as User.l2Address — pinned so a resumed rebuild is identical. */
  l2Address: Hex
  /** Present when the batch installs an r1 key; its qx/qy is also the confirmation match target. */
  r1Key?: PendingRegistrationR1Key
  /** Chain the session started on; a tick under a different chain no-ops. */
  l1ChainId: number

  // ── registration SIPA custody (deposit rail; absent on a 4337-rail record) ──
  /** The registration SIPA a sender funds — the deposit address whose sweep registers the name. */
  sipaAddress?: string
  /** The allowlisted fee beneficiary committed into the SIPA address and the consent signature. */
  beneficiaryId?: number
  /** The fee token the deposit must be paid in (`AccountRegistry.FEE_TOKEN`). */
  depositToken?: Hex
  /** Whether the initial broadcast to relayers landed (the SIPA is discoverable). */
  broadcast?: boolean
  /** ms epoch a funding transfer at/above the floor was first seen at the SIPA. */
  fundedAt?: number
  /** The L1 transfer that funded the SIPA (self-initiated deposits only; a third-party's is invisible). */
  fundingTxHash?: Hex
  /** ms epoch the registration sweep was observed (a `Sweep` event on the SIPA). */
  sweptAt?: number
  /** The deploy-and-sweep tx that registered the name. */
  sweepTxHash?: Hex

  // ── 4337 rail bookmarks (the legacy optimistic-claim machine; absent on a deposit-rail record) ──
  /** While present, THE active poll target — takes precedence over the promoted hash. */
  attempt?: PendingRegistrationAttempt
  /** Server-custody hash: only ever set by an accepted/duplicate promotion, never blanked. */
  userOpHash?: Hex
  /** ms epoch a successful receipt was seen — the non-terminal confirming marker. */
  receiptConfirmedAt?: number
  /** A hash whose receipt came back success:false — poll-target selection skips it. */
  receiptFailedHash?: Hex
  /** ms epoch of the accepted bundle POST (custody established). */
  submittedAt?: number

  phase: PendingRegistrationPhase
  /** ms epoch before which resume must not re-run mutating calls (server Retry-After / backoff floor). */
  nextAttemptAt?: number
  /** Armed re-broadcast cycles — incremented only once sign-deps are in hand, right before signDomain. */
  retries: number
  /** ms epoch when the session created the record. */
  startTime: number
  /** ms epoch when the record reached a terminal phase. */
  endTime?: number
}

const KEY_PENDING_REGISTRATION = "@obsidion/pending-registration/records"

/** Silent re-broadcasts stop being silent past either bound; detection continues. */
export const ESCALATION_MAX_RETRIES = 3
export const ESCALATION_MAX_AGE_MS = 48 * 60 * 60 * 1000

const TERMINAL_PHASES: ReadonlySet<PendingRegistrationPhase> = new Set([
  "confirmed",
  "failed_taken",
  "failed_terminal",
])

export function isTerminalRegistrationPhase(phase: PendingRegistrationPhase): boolean {
  return TERMINAL_PHASES.has(phase)
}

/** Past either bound the machine stops silent re-broadcasting; the re-broadcast branch becomes manual-only. */
export function isRegistrationEscalated(
  record: Pick<PendingRegistrationRecord, "retries" | "startTime">,
  nowMs: number = Date.now(),
): boolean {
  return record.retries >= ESCALATION_MAX_RETRIES || nowMs - record.startTime > ESCALATION_MAX_AGE_MS
}

/** The badge state a record projects to; failure states persist until the user re-enters claiming. */
export function registrationUiState(
  record: PendingRegistrationRecord | null,
  nowMs: number = Date.now(),
): RegistrationUiState {
  if (!record) return "none"
  if (record.phase === "confirmed") return "none"
  if (record.phase === "failed_taken" || record.phase === "failed_terminal") return "failed"
  if (isRegistrationEscalated(record, nowMs)) return "escalated"
  return "pending"
}

function matchesWallet(record: PendingRegistrationRecord, l2Address?: string): boolean {
  return l2Address === undefined || record.l2Address.toLowerCase() === l2Address.toLowerCase()
}

type UpdatedListener = (record: PendingRegistrationRecord) => void
type ListChangedListener = (records: PendingRegistrationRecord[]) => void

/**
 * Storage can hold records written against an older schema that carried the NameClaim and an
 * FPC-setup flag. Terminal records are never pruned and `upsert` spreads the stored object, so both
 * keys are dropped as a record comes off storage — `NameClaimStore` owns the claim. The 4337
 * userOp/receipt bookmarks are LIVE fields of that rail's records and are kept.
 */
function stripLegacyKeys(record: PendingRegistrationRecord): PendingRegistrationRecord {
  const { claim, l2SetupComplete, ...rest } = record as PendingRegistrationRecord & {
    claim?: unknown
    l2SetupComplete?: unknown
  }
  return rest
}

export class PendingRegistrationStore {
  private static instance: PendingRegistrationStore | null = null
  private store: RecordStorage<PendingRegistrationRecord>

  private constructor(storage: IStorageAdapter) {
    this.store = new RecordStorage<PendingRegistrationRecord>({
      storage,
      storageKey: KEY_PENDING_REGISTRATION,
      keyOf: (r) => r.account.toLowerCase(),
      sortBy: (r) => r.startTime,
      label: "PendingRegistrationStore",
      strict: true,
      normalize: stripLegacyKeys,
    })
  }

  /** First call must pass a storage adapter; any IStorageAdapter works — the record holds no secrets. */
  static get(storage?: IStorageAdapter): PendingRegistrationStore {
    if (!PendingRegistrationStore.instance) {
      if (!storage) {
        throw new Error("First call to PendingRegistrationStore.get() requires a storage adapter")
      }
      PendingRegistrationStore.instance = new PendingRegistrationStore(storage)
    }
    return PendingRegistrationStore.instance
  }

  async load(): Promise<void> {
    return this.store.load()
  }

  get(account: string): PendingRegistrationRecord | null {
    return this.store.getByKey(account.toLowerCase())
  }

  list(): PendingRegistrationRecord[] {
    return this.store.list()
  }

  /**
   * The most recent non-terminal record — the one the resume driver and badges act on.
   * `l2Address` scopes to one wallet: badge surfaces pass the active wallet so a record another
   * wallet on this device left in flight never pins their status.
   */
  current(l2Address?: string): PendingRegistrationRecord | null {
    // list() is newest-first (RecordStorage sorts by startTime descending), so [0] is the latest.
    return (
      this.store
        .list()
        .find((r) => !isTerminalRegistrationPhase(r.phase) && matchesWallet(r, l2Address)) ?? null
    )
  }

  /** The most recent record in a failed phase — surfaces the re-claim notice until acknowledged. */
  latestFailed(l2Address?: string): PendingRegistrationRecord | null {
    return (
      this.store
        .list()
        .find(
          (r) =>
            (r.phase === "failed_taken" || r.phase === "failed_terminal") &&
            matchesWallet(r, l2Address),
        ) ?? null
    )
  }

  async upsert(
    account: string,
    patch: Partial<PendingRegistrationRecord>,
    fallback?: Omit<PendingRegistrationRecord, "account">,
  ): Promise<PendingRegistrationRecord> {
    await this.store.load()
    const key = account.toLowerCase()
    const existing = this.store.getByKey(key)

    let next: PendingRegistrationRecord
    if (existing) {
      next = { ...existing, ...patch, account }
    } else {
      if (!fallback) {
        throw new Error(
          `PendingRegistrationStore.upsert: no existing record for ${account} and no fallback supplied`,
        )
      }
      next = { ...fallback, ...patch, account }
    }

    if (TERMINAL_PHASES.has(next.phase)) {
      if (!next.endTime) next.endTime = Date.now()
      // 4337 rail: in-flight bookmarks are meaningless on a closed record; the promoted hash and
      // submittedAt stay as diagnostics.
      delete next.attempt
      delete next.receiptConfirmedAt
      delete next.receiptFailedHash
    }

    return this.store.setRecord(key, next)
  }

  async close(account: string, phase: PendingRegistrationPhase): Promise<PendingRegistrationRecord> {
    return this.upsert(account, { phase })
  }

  async remove(account: string): Promise<void> {
    await this.store.removeByKey(account.toLowerCase())
  }

  async clearAll(): Promise<void> {
    await this.store.clearAll()
  }

  onUpdated(listener: UpdatedListener): () => void {
    return this.store.onUpdated(listener)
  }

  onListChanged(listener: ListChangedListener): () => void {
    return this.store.onListChanged(listener)
  }
}
