/**
 * PendingRegistrationStore — the persisted state machine behind optimistic tag onboarding.
 *
 * One record per predicted L1 account, created when the foreground signing session submits and
 * closed when the Registry confirms (or the name is lost). The record carries the fully signed
 * sponsored op — a bearer authorization (account signature + paymaster grant) — so the store
 * hard-requires an EncryptedStorageAdapter and redacts the signed material on terminal close.
 *
 * Singleton + IStorageAdapter pattern over the RecordStorage kernel (mirrors SIPADepositStore;
 * the encrypted-adapter guard mirrors PendingTxStore).
 */

import type { IStorageAdapter } from "../../storages/adapter"
import { EncryptedStorageAdapter } from "../../storages/EncryptedStorageAdapter"
import { RecordStorage } from "../bridge/RecordStorage"

export type PendingRegistrationPhase =
  | "submitted" // signing session done; the registration is being driven to chain
  | "confirmed" // Registry resolves the name to our account. Terminal.
  | "failed_taken" // name race lost to another claimant. Terminal.
  | "failed_terminal" // execution failure with the name unclaimed. Terminal.

/** UI projection of the record: what the badge surfaces render. */
export type RegistrationUiState = "none" | "pending" | "escalated" | "failed"

export interface PendingRegistrationRecord {
  /** Predicted L1 OxideAccount (canonical key, lowercased on store). */
  account: string
  /** Bare tag ("alice"). */
  tag: string
  /** Full registered name ("alice.zk.money"). */
  name: string
  /** Wire nameHash the Registry keys on. */
  nameHash: string
  /** The L2 address recorded as User.l2Address — pinned so a resumed rebuild is identical. */
  l2Address: string
  /** Whether the batch installed an r1 key — pinned so a resumed rebuild is identical. */
  r1KeyUsed: boolean
  phase: PendingRegistrationPhase
  /** Async deploy submission hash; resume skips the deploy POST while status shows undeployed. */
  deployTxHash?: string
  /** ms epoch of the last deploy POST; resume re-POSTs the (idempotent) deploy once this is stale,
   *  so a dropped/evicted deploy tx doesn't wedge the registration forever. */
  deploySubmittedAt?: number
  /** Async-disabled server fallback: a legacy deploy response means the deploy already mined. */
  deployKnownComplete?: boolean
  /** The signed sponsored op (JSON wire shape). Re-POSTed verbatim while its grant is live; redacted on close. */
  signedOp?: Record<string, string>
  userOpHash?: string
  /** ms epoch of the last bundle POST; gates re-submission so a slow-mining op isn't re-POSTed
   *  every tick (each duplicate lands a fresh handleOps tx that AA25-reverts once one mines). */
  bundleSubmittedAt?: number
  /** Sponsorship grant expiry (unix seconds); past it an unmined op needs a re-sign. */
  validUntil?: number
  /** NameClaim deadline (unix seconds) embedded in the signed op. */
  domainDeadline?: number
  /** Genuine grant expiries in a row (not transient errors) — drives escalation. */
  consecutiveExpiries: number
  /** ms epoch before which resume must not re-run mutating calls (server Retry-After). */
  nextAttemptAt?: number
  /** ms epoch when the session submitted. */
  startTime: number
  /** ms epoch when the record reached a terminal phase. */
  endTime?: number
}

const KEY_PENDING_REGISTRATION = "@obsidion/pending-registration/records"

/** Silent re-signs stop being silent past either bound (U4 escalation). */
export const ESCALATION_MAX_EXPIRIES = 3
export const ESCALATION_MAX_AGE_MS = 48 * 60 * 60 * 1000

const TERMINAL_PHASES: ReadonlySet<PendingRegistrationPhase> = new Set([
  "confirmed",
  "failed_taken",
  "failed_terminal",
])

export function isTerminalRegistrationPhase(phase: PendingRegistrationPhase): boolean {
  return TERMINAL_PHASES.has(phase)
}

/** The badge state a record projects to; failure states persist until the user re-enters claiming. */
export function registrationUiState(
  record: PendingRegistrationRecord | null,
  nowMs: number = Date.now(),
): RegistrationUiState {
  if (!record) return "none"
  if (record.phase === "confirmed") return "none"
  if (record.phase === "failed_taken" || record.phase === "failed_terminal") return "failed"
  if (
    record.consecutiveExpiries >= ESCALATION_MAX_EXPIRIES ||
    nowMs - record.startTime > ESCALATION_MAX_AGE_MS
  ) {
    return "escalated"
  }
  return "pending"
}

type UpdatedListener = (record: PendingRegistrationRecord) => void
type ListChangedListener = (records: PendingRegistrationRecord[]) => void

export class PendingRegistrationStore {
  private static instance: PendingRegistrationStore | null = null
  private store: RecordStorage<PendingRegistrationRecord>

  private constructor(storage: EncryptedStorageAdapter) {
    this.store = new RecordStorage<PendingRegistrationRecord>({
      storage,
      storageKey: KEY_PENDING_REGISTRATION,
      keyOf: (r) => r.account.toLowerCase(),
      sortBy: (r) => r.startTime,
      label: "PendingRegistrationStore",
    })
  }

  /** First call must pass an EncryptedStorageAdapter — the record holds a signed sponsored op. */
  static get(storage?: IStorageAdapter): PendingRegistrationStore {
    if (!PendingRegistrationStore.instance) {
      if (!storage) {
        throw new Error("First call to PendingRegistrationStore.get() requires a storage adapter")
      }
      if (!EncryptedStorageAdapter.isEncrypted(storage)) {
        throw new Error(
          "PendingRegistrationStore requires an EncryptedStorageAdapter — the persisted record " +
            "contains a signed sponsored op (a bearer authorization).",
        )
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
      // The signed op + grant is bearer-grade; a closed record must not keep it.
      delete next.signedOp
      delete next.userOpHash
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
