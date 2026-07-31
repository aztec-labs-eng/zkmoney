/**
 * PendingRegistrationStore — the persisted state machine behind optimistic tag onboarding.
 *
 * One record per predicted L1 account, created when the foreground signing session signs and
 * closed when the Registry confirms (or the name is lost). The record holds NO bearer material:
 * nothing in it lets a third party act, spend, or redirect. Re-signing replaces re-submitting a
 * stored op, so the record is plain bookkeeping plus two account-bound artifacts — the NameClaim
 * authorization (only usable for this account's benefit) and the account's own public r1 key —
 * valid in plain (unencrypted) storage on every platform.
 *
 * Writes are strict: a failed adapter write rejects the mutation so the session/resume machine
 * never proceeds believing a bookmark is durable when it is not. The in-memory record survives a
 * failed write and re-persists with the next successful mutation.
 *
 * Singleton + IStorageAdapter pattern over the RecordStorage kernel (mirrors SIPADepositStore).
 */

import type { Hex } from "viem"

import type { IStorageAdapter } from "../../storages/adapter"
import { RecordStorage } from "../bridge/RecordStorage"

export type PendingRegistrationPhase =
  | "submitted" // signing session persisted the record; the attempt/hash fields say how far it got
  | "confirmed" // Registry resolves the name to our account. Terminal.
  | "failed_taken" // name race lost to another claimant. Terminal.
  | "failed_terminal" // claim budget exhausted with the name unclaimed. Terminal.

/** UI projection of the record: what the badge surfaces render. */
export type RegistrationUiState = "none" | "pending" | "escalated" | "failed"

/** The NameClaim authorization (EIP-712, account-bound). Persisted so the web L2 step survives a reload. */
export interface PendingRegistrationClaim {
  signature: Hex
  nonce: string
  /** Unix seconds (wire shape) among ms-epoch siblings — deliberate asymmetry. */
  deadline: string
}

/** The public P-256 key the original session included — pinned by value so a resumed rebuild is identical. */
export interface PendingRegistrationR1Key {
  qx: Hex
  qy: Hex
}

/** Locally-derived op hash stamped BEFORE every bundle POST — the pollable bookmark for a lost response. */
export interface PendingRegistrationAttempt {
  userOpHash: Hex
  /** ms epoch of the POST attempt; drives the submit window while the attempt is outstanding. */
  attemptedAt: number
}

export interface PendingRegistrationRecord {
  /** Predicted L1 OxideAccount (canonical key, lowercased on store). */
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
  /** Cleared once consumed (markL2SetupComplete) or on a failed_* close; survives a pre-L2 confirmed close. */
  claim?: PendingRegistrationClaim
  /** While present, THE active poll target — takes precedence over the promoted hash. */
  attempt?: PendingRegistrationAttempt
  /** Server-custody hash: only ever set by an accepted/duplicate promotion, never blanked. */
  userOpHash?: Hex
  /** ms epoch a successful receipt was seen — the non-terminal confirming marker. */
  receiptConfirmedAt?: number
  /** A hash whose receipt came back success:false — poll-target selection skips it. */
  receiptFailedHash?: Hex
  /** ClaimFPC's one-per-account subscription has been consumed; every retry/reclaim skips connectFpc. */
  l2SetupComplete?: boolean
  phase: PendingRegistrationPhase
  /** ms epoch of the accepted bundle POST (custody established). */
  submittedAt?: number
  /** ms epoch before which resume must not re-run mutating calls (server Retry-After). */
  nextAttemptAt?: number
  /** Armed re-sign cycles — incremented only once sign-deps are in hand, right before signDomain. */
  retries: number
  /** ms epoch when the session created the record. */
  startTime: number
  /** ms epoch when the record reached a terminal phase. */
  endTime?: number
}

const KEY_PENDING_REGISTRATION = "@obsidion/pending-registration/records"

/** Silent re-signs stop being silent past either bound; polling continues. */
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

/** Past either bound the machine stops silent re-signing; the re-sign branch becomes manual-only. */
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

type UpdatedListener = (record: PendingRegistrationRecord) => void
type ListChangedListener = (records: PendingRegistrationRecord[]) => void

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

  /** The most recent non-terminal record — the one the resume driver and badges act on. */
  current(): PendingRegistrationRecord | null {
    // list() is newest-first (RecordStorage sorts by startTime descending), so [0] is the latest.
    return this.store.list().find((r) => !isTerminalRegistrationPhase(r.phase)) ?? null
  }

  /** The most recent record in a failed phase — surfaces the re-claim notice until acknowledged. */
  latestFailed(): PendingRegistrationRecord | null {
    return (
      this.store
        .list()
        .find((r) => r.phase === "failed_taken" || r.phase === "failed_terminal") ?? null
    )
  }

  /**
   * The most recent record closed `confirmed` with an unconsumed claim — the web
   * finish-pending-setup discovery point. Terminal records are invisible to `current()`,
   * so without this selector a claim preserved through a confirmed close is unreachable.
   */
  latestConfirmedNeedingL2Setup(): PendingRegistrationRecord | null {
    return (
      this.store
        .list()
        .find((r) => r.phase === "confirmed" && r.claim !== undefined && r.l2SetupComplete !== true) ??
      null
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
      // In-flight bookmarks are meaningless on a closed record; the promoted hash and
      // submittedAt stay as diagnostics. The claim survives a confirmed close only while
      // the L2 step is still owed; l2SetupComplete always survives (the account's
      // subscription remains consumed regardless of how this record closed).
      delete next.attempt
      delete next.receiptConfirmedAt
      delete next.receiptFailedHash
      if (next.phase !== "confirmed" || next.l2SetupComplete === true) {
        delete next.claim
      }
    }

    return this.store.setRecord(key, next)
  }

  async close(account: string, phase: PendingRegistrationPhase): Promise<PendingRegistrationRecord> {
    return this.upsert(account, { phase })
  }

  /** The web L2 step's single mutation point: consume the claim and mark the subscription used. */
  async markL2SetupComplete(account: string): Promise<PendingRegistrationRecord> {
    await this.store.load()
    const key = account.toLowerCase()
    const existing = this.store.getByKey(key)
    if (!existing) {
      throw new Error(`PendingRegistrationStore.markL2SetupComplete: no record for ${account}`)
    }
    const next: PendingRegistrationRecord = { ...existing, l2SetupComplete: true }
    delete next.claim
    return this.store.setRecord(key, next)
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
