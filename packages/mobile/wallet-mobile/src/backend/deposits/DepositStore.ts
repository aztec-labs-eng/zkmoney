/**
 * DepositStore — Standalone storage for L1→L2 stealth deposit tracking.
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
 */

import type { IStorageAdapter } from "@obsidion/front-core"
import type { Address, Hash } from "viem"

export type DepositPhase =
  | "awaiting_funds" // EIP-681 deeplink fired, gateway hasn't seen funds yet. Hidden from UI.
  | "l1_pending" // L1 tx in mempool / awaiting confirmations
  | "detecting" // L1 confirmed, SweepPoller hasn't picked it up yet
  | "sweeping" // Relayer is deploying StealthDeposit + portal call
  | "claiming" // L1 done, waiting for L1→L2 message + L2 claim_private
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
  /** L1 sweep tx hash (factory.deploy → portal.depositToAztec) */
  sweepTxHash?: Hash
  /** L2 claim_private tx hash */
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

export class DepositStore {
  private static instance: DepositStore | null = null
  private storage: IStorageAdapter
  private records = new Map<string, DepositRecord>()
  private loaded = false
  private loadPromise: Promise<void> | null = null
  private updatedListeners = new Set<UpdatedListener>()
  private listChangedListeners = new Set<ListChangedListener>()

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): DepositStore {
    if (!DepositStore.instance) {
      if (!storage) {
        throw new Error("First call to DepositStore.get() requires a storage adapter")
      }
      DepositStore.instance = new DepositStore(storage)
    }
    return DepositStore.instance
  }

  // ============================================================================
  // Persistence
  // ============================================================================

  /**
   * Lazily hydrate from storage. Subsequent calls reuse the same promise so
   * concurrent callers don't double-load.
   */
  async load(): Promise<void> {
    if (this.loaded) return
    if (this.loadPromise) return this.loadPromise

    this.loadPromise = (async () => {
      try {
        const raw = await this.storage.getItem(KEY_DEPOSITS)
        if (raw) {
          const parsed = JSON.parse(raw) as Record<string, DepositRecord>
          for (const [addr, record] of Object.entries(parsed)) {
            this.records.set(addr.toLowerCase(), record)
          }
        }
      } catch (err) {
        console.warn("[DepositStore] Failed to load from storage:", err)
      } finally {
        this.loaded = true
      }
    })()

    return this.loadPromise
  }

  private async persist(): Promise<void> {
    const obj: Record<string, DepositRecord> = {}
    for (const [addr, record] of this.records.entries()) {
      obj[addr] = record
    }
    try {
      await this.storage.setItem(KEY_DEPOSITS, JSON.stringify(obj))
    } catch (err) {
      console.warn("[DepositStore] Failed to persist:", err)
    }
  }

  // ============================================================================
  // Reads
  // ============================================================================

  get(depositAddress: Address): DepositRecord | null {
    return this.records.get(depositAddress.toLowerCase()) ?? null
  }

  list(): DepositRecord[] {
    // Newest first — useful for activity feeds
    return Array.from(this.records.values()).sort((a, b) => b.startTime - a.startTime)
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
    await this.load()

    const key = depositAddress.toLowerCase()
    const existing = this.records.get(key)

    let next: DepositRecord
    if (existing) {
      next = { ...existing, ...patch, depositAddress }
    } else {
      if (!fallback) {
        throw new Error(
          `DepositStore.upsert: no existing record for ${depositAddress} and no fallback supplied`,
        )
      }
      next = {
        ...fallback,
        ...patch,
        depositAddress,
      }
    }

    if (
      (next.phase === "done" || next.phase === "failed" || next.phase === "expired") &&
      !next.endTime
    ) {
      next.endTime = Date.now()
    }

    this.records.set(key, next)
    await this.persist()

    this.emitUpdated(next)
    this.emitListChanged()
    return next
  }

  async remove(depositAddress: Address): Promise<void> {
    await this.load()
    const key = depositAddress.toLowerCase()
    if (this.records.delete(key)) {
      await this.persist()
      this.emitListChanged()
    }
  }

  async clearAll(): Promise<void> {
    this.records.clear()
    await this.storage.removeItem(KEY_DEPOSITS)
    this.emitListChanged()
  }

  // ============================================================================
  // Subscriptions
  // ============================================================================

  /**
   * Subscribe to per-record updates. Fires whenever a single record is upserted.
   * Returns an unsubscribe function.
   */
  onUpdated(listener: UpdatedListener): () => void {
    this.updatedListeners.add(listener)
    return () => this.updatedListeners.delete(listener)
  }

  /**
   * Subscribe to changes in the full list (any insert/update/remove/clear).
   * Returns an unsubscribe function.
   */
  onListChanged(listener: ListChangedListener): () => void {
    this.listChangedListeners.add(listener)
    return () => this.listChangedListeners.delete(listener)
  }

  private emitUpdated(record: DepositRecord): void {
    for (const listener of this.updatedListeners) {
      try {
        listener(record)
      } catch (err) {
        console.warn("[DepositStore] updated listener error:", err)
      }
    }
  }

  private emitListChanged(): void {
    const snapshot = this.list()
    for (const listener of this.listChangedListeners) {
      try {
        listener(snapshot)
      } catch (err) {
        console.warn("[DepositStore] listChanged listener error:", err)
      }
    }
  }
}
