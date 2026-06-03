/**
 * DepositStorage — Standalone storage for L1→L2 stealth deposit tracking.
 *
 * Deposits aren't bound to an Aztec account: they're keyed by the CREATE2
 * stealth address and live alongside the L1 sender's session. The activity
 * tab reads from this store directly via the DepositTrackingService.
 *
 * Singleton + IStorageAdapter pattern matches AppAttestStorage.
 *
 * Persistence: serialized to a single JSON object under one storage key,
 * keyed by lowercased depositAddress. No backfill from gateway state —
 * deposits are session-forward only (only ones initiated in-app are tracked).
 *
 * Plumbing (load/persist/listeners) is delegated to the generic RecordStorage
 * kernel so DepositStorage and WithdrawalStorage share one implementation of
 * those invariants.
 */

import type { IStorageAdapter } from "../../storages/adapter"
import type { Address, Hash } from "viem"
import { RecordStorage } from "../bridge/RecordStorage"

export type DepositPhase =
  | "awaiting_funds" // EIP-681 deeplink fired, gateway hasn't seen funds yet. Hidden from UI.
  | "l1_pending" // L1 tx in mempool / awaiting confirmations
  | "detecting" // L1 confirmed, SweepPoller hasn't picked it up yet
  | "sweeping" // Relayer is deploying StealthDeposit + portal call
  | "claiming" // L1 done, waiting for L1→L2 message + L2 bridge `claim`
  | "stalled" // Bridge is temporarily unreachable; reconcile loop will recover. Non-terminal.
  | "expired" // Polling stopped due to TTL (user never funded). Hidden from UI. Revivable via DepositTrackingService.reviveExpired() on app start.
  | "done" // Sweep + claim complete
  | "failed"

export interface DepositRecord {
  /** CREATE2 stealth deposit address (canonical key, lowercased on store) */
  depositAddress: Address
  /** L1 transfer tx hash (the user's wallet → stealth address) */
  l1TxHash: Hash
  /** L1 chain ID the deposit was made on */
  l1ChainId: number
  /** Decimal amount string in token units (e.g. "12.5") */
  amount: string
  /** Token ticker for display ("USDC") */
  tokenSymbol: string
  /** L1 address of the linked wallet (not the deposit address). */
  walletAddress: string
  /** Current phase */
  phase: DepositPhase
  /** Relayer job ID once SweepPoller has triggered the sweep */
  jobId?: string
  /** L1 sweep tx hash (factory.deploy → portal.deposit) */
  sweepTxHash?: Hash
  /** L2 bridge `claim` tx hash */
  claimTxHash?: string
  /** Error message when phase === "failed" */
  error?: string
  /** ms epoch when the deposit record was first created */
  startTime: number
  /** ms epoch when the deposit reached a terminal phase */
  endTime?: number
  /** Display name of the linked wallet that initiated this deposit. */
  walletName?: string

  /** Logo URL of the linked wallet. */
  walletImageUrl?: string

  /**
   * Provider slug for the linked wallet (e.g. "rainbow", "metamask",
   * "coinbase"). The provider scope on counterparty identity
   * `wallet:<provider>:<addressLower>`. Optional at the type level so legacy
   * records (pre-bridge.migration.v1) can be read without throwing; reads
   * default to "unknown" via `walletProviderSlug(record.walletId)` /
   * `walletProviderSlugByName(record.walletName)`. Backfilled by the
   * migration on first launch after upgrade; populated on new writes by the
   * deposit flow from `selectedExternalWallet.slug`.
   */
  walletProvider?: string

  /**
   * L1 funding tx hash, sourced from the gateway's on-chain Transfer scan.
   * Authoritative for the EIP-681 path (where we never see the user's signed
   * tx). Mirrors the WC-path `l1TxHash` for the WC path. Both fields can
   * differ if the user paid via a different wallet than the WC session, in
   * which case `fundingTxHash` is the truth.
   */
  fundingTxHash?: Hash
  /** L1 sender of the funding transfer (gateway-reported). */
  fundingFromAddress?: Address
  /** Funded amount in raw token units (gateway-reported). */
  fundingAmount?: string
}

const KEY_DEPOSITS = "@obsidion/deposits/records"

type UpdatedListener = (record: DepositRecord) => void
type ListChangedListener = (records: DepositRecord[]) => void

const TERMINAL_ENDTIME_PHASES: ReadonlySet<DepositPhase> = new Set(["done", "failed", "expired"])

export class DepositStorage {
  private static instance: DepositStorage | null = null
  private store: RecordStorage<DepositRecord>

  private constructor(storage: IStorageAdapter) {
    this.store = new RecordStorage<DepositRecord>({
      storage,
      storageKey: KEY_DEPOSITS,
      keyOf: (r) => r.depositAddress.toLowerCase(),
      sortBy: (r) => r.startTime,
      label: "DepositStorage",
    })
  }

  static get(storage?: IStorageAdapter): DepositStorage {
    if (!DepositStorage.instance) {
      if (!storage) {
        throw new Error("First call to DepositStorage.get() requires a storage adapter")
      }
      DepositStorage.instance = new DepositStorage(storage)
    }
    return DepositStorage.instance
  }

  // ============================================================================
  // Persistence (delegated to kernel)
  // ============================================================================

  async load(): Promise<void> {
    return this.store.load()
  }

  // ============================================================================
  // Reads
  // ============================================================================

  get(depositAddress: Address): DepositRecord | null {
    return this.store.getByKey(depositAddress.toLowerCase())
  }

  list(): DepositRecord[] {
    return this.store.list()
  }

  /**
   * Records in a terminal phase (`done`, `failed`, `expired`) — the only ones a
   * backup needs to surface, since in-flight deposits resume from chain rescan.
   * Keeps the module-private `TERMINAL_ENDTIME_PHASES` set encapsulated.
   */
  listTerminal(): DepositRecord[] {
    return this.store.list().filter((r) => TERMINAL_ENDTIME_PHASES.has(r.phase))
  }

  // ============================================================================
  // Writes
  // ============================================================================

  /**
   * Insert or merge a deposit record. Partial updates are shallow-merged onto
   * the existing record so callers can patch a single field (e.g. just the
   * phase) without re-supplying every field.
   *
   * Sets endTime automatically when transitioning into a terminal phase.
   */
  async upsert(
    depositAddress: Address,
    patch: Partial<DepositRecord> & Pick<DepositRecord, "phase">,
    fallback?: Omit<DepositRecord, "depositAddress" | "phase">,
  ): Promise<DepositRecord> {
    await this.store.load()

    const key = depositAddress.toLowerCase()
    const existing = this.store.getByKey(key)

    let next: DepositRecord
    if (existing) {
      next = { ...existing, ...patch, depositAddress }
    } else {
      if (!fallback) {
        throw new Error(
          `DepositStorage.upsert: no existing record for ${depositAddress} and no fallback supplied`,
        )
      }
      next = {
        ...fallback,
        ...patch,
        depositAddress,
      }
    }

    if (TERMINAL_ENDTIME_PHASES.has(next.phase) && !next.endTime) {
      next.endTime = Date.now()
    }

    return this.store.setRecord(key, next)
  }

  /**
   * Insert a record only if its key is not already present; otherwise skip
   * (the live record wins — we never overwrite). Returns `true` when a new
   * record was inserted, `false` when an existing record was left untouched.
   *
   * `load()` runs first because `RecordStorage.getByKey` reads the in-memory
   * Map without loading; on a fresh process that would read empty and risk
   * clobbering a live record. Mirrors how `upsert` loads before reading.
   */
  async insertIfAbsent(record: DepositRecord): Promise<boolean> {
    await this.store.load()

    const key = record.depositAddress.toLowerCase()
    if (this.store.getByKey(key)) return false

    await this.store.setRecord(key, record)
    return true
  }

  async remove(depositAddress: Address): Promise<void> {
    await this.store.removeByKey(depositAddress.toLowerCase())
  }

  async clearAll(): Promise<void> {
    await this.store.clearAll()
  }

  // ============================================================================
  // Subscriptions (delegated to kernel)
  // ============================================================================

  /**
   * Subscribe to per-record updates. Fires whenever a single record is upserted.
   * Returns an unsubscribe function.
   */
  onUpdated(listener: UpdatedListener): () => void {
    return this.store.onUpdated(listener)
  }

  /**
   * Subscribe to changes in the full list (any insert/update/remove/clear).
   * Returns an unsubscribe function.
   */
  onListChanged(listener: ListChangedListener): () => void {
    return this.store.onListChanged(listener)
  }
}
