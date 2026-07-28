// Post-inclusion watch set: owns mined records until FINALIZED/DROPPED, with reorg-scoped
// re-checks, grace-window alert debounce, anchor rewrite on re-inclusion, epoch-guarded confirm
// writes, and freeze stand-down.
//
// Tiers advance from the watcher's chain-tips snapshot, so the steady-state cost is one node call
// for the whole watch set rather than one receipt read per entry. Receipts remain for the two
// questions tips cannot answer: an entry's first read, and the re-read after a reorg.
// Receipt lookups stay structural — platform layers adapt a real node to ReorgNodeLike.

import { QueueStatus } from "@obsidion/sdk"
import type { L2Tips } from "@aztec/stdlib/block"
import {
  hasBlockMoved,
  INCLUDED_TIERS,
  isRevertedInclusion,
  tierForAnchor,
  type L2TxTier,
  type ReorgNodeLike,
} from "../chain/receiptTypes"
import { TransactionStorage } from "../../storages/TransactionStorage"

// `reorgEpoch` identifies the reorg episode the outcome belongs to (notification identity).
export type ConfirmationOutcome = { txHash: string } & (
  | { type: "demoted" }
  | { type: "re-confirmed"; hadAlerted: boolean; reorgEpoch?: number }
  | { type: "failed"; reorgEpoch?: number }
  | { type: "grace-expired"; reorgEpoch?: number }
  | { type: "finalized" }
  | { type: "exit-required" }
)

export type ConfirmationListener = (outcome: ConfirmationOutcome) => void

/** Store surface the tracker writes through; satisfied by TransactionStorage. */
export type ConfirmationTrackerStore = Pick<
  TransactionStorage,
  "demoteByTxHash" | "updateByTxHash" | "updateTransaction" | "getTransactions"
>

export interface ConfirmationTrackerOptions {
  node: ReorgNodeLike
  transactionStorage?: ConfirmationTrackerStore
  recheckIntervalMs?: number
  /** Slower cadence once a record reaches PROVEN — settled lookups are expensive. */
  postProvenRecheckIntervalMs?: number
  graceWindowMs?: number
  /** Override for unit tests — defaults to `setInterval` / `clearInterval`. */
  scheduler?: {
    setInterval: (cb: () => void, ms: number) => unknown
    clearInterval: (handle: unknown) => void
  }
  /** Optional clock for tests; defaults to `Date.now`. */
  now?: () => number
}

const DEFAULT_RECHECK_INTERVAL_MS = 30_000
const DEFAULT_POST_PROVEN_RECHECK_INTERVAL_MS = 5 * 60_000
const DEFAULT_GRACE_WINDOW_MS = 90_000

interface WatchEntry {
  txHash: string
  blockNumber?: number
  blockHash?: string
  tier?: L2TxTier
  /** Epoch stamped by our own demote; carried on confirm writes past the stale-writer guard. */
  reorgEpoch: number
  graceDeadline?: number
  demoted: boolean
  alerted: boolean
  lastCheckedAt?: number
  /**
   * A receipt has confirmed this anchor since the last event that could have moved it. Only a
   * verified anchor may advance by tip comparison; anything else takes the receipt path, which is
   * what keeps tier-from-tips from becoming a silent false-promotion.
   */
  anchorVerified: boolean
  /** At or below the proven tip, so the chain can no longer move it. */
  settled: boolean
}

export class ConfirmationTracker {
  private static instance: ConfirmationTracker | null = null

  private node: ReorgNodeLike | null = null
  private store: ConfirmationTrackerStore | null = null
  private recheckIntervalMs = DEFAULT_RECHECK_INTERVAL_MS
  private postProvenRecheckIntervalMs = DEFAULT_POST_PROVEN_RECHECK_INTERVAL_MS
  private graceWindowMs = DEFAULT_GRACE_WINDOW_MS
  private scheduler: NonNullable<ConfirmationTrackerOptions["scheduler"]> = {
    setInterval: (cb, ms) =>
      (globalThis as unknown as { setInterval: typeof setInterval }).setInterval(cb, ms),
    clearInterval: (handle) =>
      (globalThis as unknown as { clearInterval: typeof clearInterval }).clearInterval(
        handle as ReturnType<typeof setInterval>,
      ),
  }
  private now: () => number = Date.now

  private entries = new Map<string, WatchEntry>()
  private lastTips: L2Tips | null = null
  private listeners = new Set<ConfirmationListener>()
  private intervalHandle: unknown = null
  private running = false
  private frozen = false
  private tickInFlight = false
  private unsubscribers: Array<() => void> = []

  private constructor() {}

  /** First-call-wins singleton: first call must pass options; later calls ignore them. */
  static get(options?: ConfirmationTrackerOptions): ConfirmationTracker {
    if (!ConfirmationTracker.instance) {
      ConfirmationTracker.instance = new ConfirmationTracker()
    }
    const inst = ConfirmationTracker.instance
    if (options && !inst.node) {
      inst.node = options.node
      if (options.transactionStorage) inst.store = options.transactionStorage
      if (options.recheckIntervalMs !== undefined)
        inst.recheckIntervalMs = options.recheckIntervalMs
      if (options.postProvenRecheckIntervalMs !== undefined)
        inst.postProvenRecheckIntervalMs = options.postProvenRecheckIntervalMs
      if (options.graceWindowMs !== undefined) inst.graceWindowMs = options.graceWindowMs
      if (options.scheduler) inst.scheduler = options.scheduler
      if (options.now) inst.now = options.now
    }
    return inst
  }

  /** Test-only reset. */
  static reset(): void {
    const inst = ConfirmationTracker.instance
    if (inst) {
      try {
        inst.stop()
        for (const unsub of inst.unsubscribers) unsub()
      } finally {
        ConfirmationTracker.instance = null
      }
    }
  }

  subscribe(listener: ConfirmationListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  start(): void {
    if (this.running) return
    if (!this.node) throw new Error("First call to ConfirmationTracker.get() requires options")
    this.running = true
    this.intervalHandle = this.scheduler.setInterval(() => this.tick(), this.recheckIntervalMs)
  }

  stop(): void {
    if (!this.running) return
    this.running = false
    this.scheduler.clearInterval(this.intervalHandle)
    this.intervalHandle = null
  }

  /**
   * Idempotent add; the first re-check fills a missing anchor from the receipt. `state` seeds
   * a reorg-layer demote done outside the tracker (the reconcile pass) so re-confirm fires;
   * on an already-tracked hash it merges into the entry instead of no-op'ing.
   */
  track(
    txHash: string,
    anchor?: { blockNumber?: number; blockHash?: string },
    state?: { demoted?: boolean; reorgEpoch?: number },
  ): void {
    const key = txHash.toLowerCase()
    const existing = this.entries.get(key)
    if (existing) {
      if (state?.reorgEpoch !== undefined)
        existing.reorgEpoch = Math.max(existing.reorgEpoch, state.reorgEpoch)
      if (state?.demoted) {
        existing.demoted = true
        existing.anchorVerified = false
        existing.settled = false
        existing.graceDeadline ??= this.now() + this.graceWindowMs
      }
      return
    }
    this.entries.set(key, {
      txHash,
      blockNumber: anchor?.blockNumber,
      blockHash: anchor?.blockHash,
      reorgEpoch: state?.reorgEpoch ?? 0,
      demoted: state?.demoted ?? false,
      graceDeadline: state?.demoted ? this.now() + this.graceWindowMs : undefined,
      alerted: false,
      // a demoted handoff carries a stale anchor: it must re-read before tips may advance it
      anchorVerified: anchor?.blockNumber !== undefined && !state?.demoted,
      settled: false,
    })
  }

  untrack(txHash: string): void {
    this.entries.delete(txHash.toLowerCase())
  }

  /**
   * Subscribe to the ChainTipWatcher: scoped re-check on `reorg`, full on `deep-reorg`, and the
   * per-tick chain-state snapshot that advances tiers. A reorg invalidates the anchors it could
   * have moved before the re-check runs, so a snapshot arriving mid-flight cannot advance one of
   * them on the strength of a pre-reorg reading.
   */
  connectWatcher(watcher: {
    subscribe(
      listener: (event: { type: "reorg"; divergence: number } | { type: "deep-reorg" }) => void,
    ): () => void
    subscribeChainState?(listener: (tips: L2Tips) => void): () => void
  }): () => void {
    const unsub = watcher.subscribe((event) => {
      if (this.frozen) return
      const affected =
        event.type === "reorg"
          ? (e: WatchEntry) => e.blockNumber === undefined || e.blockNumber >= event.divergence
          : () => true
      for (const entry of this.entries.values()) {
        if (!affected(entry)) continue
        entry.anchorVerified = false
        entry.settled = false
      }
      void this.recheck(affected)
    })
    const unsubState = watcher.subscribeChainState?.((tips) => void this.onChainState(tips))
    this.unsubscribers.push(unsub)
    if (unsubState) this.unsubscribers.push(unsubState)
    return () => {
      unsub()
      unsubState?.()
    }
  }

  /**
   * One snapshot serves the whole watch set: every entry whose anchor is verified advances by
   * comparison, and only the rest cost a receipt read.
   */
  private async onChainState(tips: L2Tips): Promise<void> {
    if (!this.running || this.frozen) return
    this.lastTips = tips
    // Snapshots arrive every tick, so without this they would routinely interleave with the
    // cadence tick and classify the same entry twice — two re-confirms for one re-inclusion.
    // Skipping is safe: the next snapshot carries the same answer.
    if (this.tickInFlight) return
    this.tickInFlight = true
    try {
      for (const entry of [...this.entries.values()]) {
        if (this.frozen) return
        if (!this.entries.has(entry.txHash.toLowerCase())) continue
        if (entry.settled) continue
        try {
          if (this.servedByTips(entry)) await this.advanceByTips(entry, tips)
          else await this.checkEntry(entry)
        } catch (err) {
          console.warn("[ConfirmationTracker] chain-state pass failed:", err)
        }
      }
    } finally {
      this.tickInFlight = false
    }
  }

  /** Tips answer for an entry whose anchor is both known and still trusted. */
  private servedByTips(entry: WatchEntry): boolean {
    return entry.blockNumber !== undefined && entry.anchorVerified
  }

  private async advanceByTips(entry: WatchEntry, tips: L2Tips): Promise<void> {
    const anchor = entry.blockNumber
    if (anchor === undefined) return
    const tier = tierForAnchor(tips, anchor)
    if (tier === undefined) return // the chain has not reached this anchor yet
    if (tier === "finalized") {
      this.emit({ type: "finalized", txHash: entry.txHash })
      this.untrack(entry.txHash)
      return
    }
    if (tier !== entry.tier) await this.writeAnchor(entry, undefined, undefined, tier)
    const provenTip = tips.proven?.block?.number
    if (provenTip !== undefined && anchor <= provenTip) entry.settled = true
  }

  /**
   * Handoff from TxLifecycleService: on `pending-resolved` success the mined hash joins the
   * watch set (anchor filled by the first re-check — the lifecycle receipt carries no block).
   */
  registerLifecycleHandoff(lifecycle: {
    subscribe(
      listener: (event: { type: string; txHash?: string; outcome?: string }) => void,
    ): () => void
  }): () => void {
    const unsub = lifecycle.subscribe((event) => {
      if (event.type === "pending-resolved" && event.outcome === "success" && event.txHash) {
        this.track(event.txHash)
      }
    })
    this.unsubscribers.push(unsub)
    return unsub
  }

  /**
   * Freeze stand-down: terminal-demote every watched record, emit exit-required
   * (the producer routes to the exit flow, not a retry alert), and stop re-checking.
   */
  setFrozen(frozen: boolean): void {
    this.frozen = frozen
    if (!frozen) return
    const frozenEntries = [...this.entries.values()]
    this.entries.clear()
    void (async () => {
      for (const entry of frozenEntries) {
        try {
          await this.getStore().demoteByTxHash(entry.txHash, { terminal: "failed" })
        } catch (err) {
          console.warn("[ConfirmationTracker] freeze demote failed:", err)
        }
        this.emit({ type: "exit-required", txHash: entry.txHash })
      }
    })()
  }

  private getStore(): ConfirmationTrackerStore {
    return this.store ?? TransactionStorage.get()
  }

  private async tick(): Promise<void> {
    if (this.tickInFlight || !this.running || this.frozen) return
    this.tickInFlight = true
    try {
      const now = this.now()
      await this.recheck((entry) => {
        if (entry.settled) return false
        // a receipt would only re-learn what the last snapshot already established
        if (this.lastTips !== null && this.servedByTips(entry)) return false
        if (entry.tier !== "proven") return true
        return (
          entry.lastCheckedAt === undefined ||
          now - entry.lastCheckedAt >= this.postProvenRecheckIntervalMs
        )
      })
    } catch (err) {
      console.warn("[ConfirmationTracker] tick failed:", err)
    } finally {
      this.tickInFlight = false
    }
  }

  private async recheck(filter: (entry: WatchEntry) => boolean): Promise<void> {
    for (const entry of [...this.entries.values()]) {
      if (this.frozen) return
      if (!this.entries.has(entry.txHash.toLowerCase())) continue
      if (!filter(entry)) continue
      try {
        await this.checkEntry(entry)
      } catch (err) {
        console.warn("[ConfirmationTracker] re-check failed:", err)
      }
    }
  }

  private async checkEntry(entry: WatchEntry): Promise<void> {
    if (!this.node) return
    entry.lastCheckedAt = this.now()

    let receipt
    try {
      receipt = await this.node.getTxReceipt(entry.txHash)
    } catch {
      // transient: hold state, retry next tick — never classify a throw as dropped
      return
    }

    const status = receipt.status

    if (status === "dropped") {
      await this.resolveFailed(entry)
      return
    }

    if (isRevertedInclusion(receipt)) {
      await this.resolveFailed(entry)
      return
    }

    if (status === "finalized") {
      if (entry.demoted) await this.reconfirm(entry, receipt.blockNumber, receipt.blockHash)
      this.emit({ type: "finalized", txHash: entry.txHash })
      this.untrack(entry.txHash)
      return
    }

    if (INCLUDED_TIERS.has(status)) {
      if (entry.demoted) {
        await this.reconfirm(entry, receipt.blockNumber, receipt.blockHash)
        return
      }
      if (hasBlockMoved(entry, receipt)) {
        // moved blocks between checks: demote now, re-confirm at the new anchor next pass
        await this.demote(entry)
        return
      }
      await this.updateHealthy(entry, status as L2TxTier, receipt.blockNumber, receipt.blockHash)
      this.checkGraceExpiry(entry)
      return
    }

    if (status === "pending") {
      // regressed to the mempool
      if (!entry.demoted) {
        await this.demote(entry)
      } else {
        this.checkGraceExpiry(entry)
      }
      return
    }

    // unknown status value: hold
  }

  private async demote(entry: WatchEntry): Promise<void> {
    const result = await this.getStore().demoteByTxHash(entry.txHash)
    if (result.reorgEpoch !== undefined) entry.reorgEpoch = result.reorgEpoch
    entry.demoted = true
    // leave the proven slow lane: a demoted entry must re-check at full cadence or its
    // re-confirm/grace-expiry waits out postProvenRecheckIntervalMs
    entry.tier = undefined
    // the anchor is what just moved, so tips may not advance it again until a receipt re-reads it
    entry.anchorVerified = false
    entry.settled = false
    entry.graceDeadline = this.now() + this.graceWindowMs
    this.emit({ type: "demoted", txHash: entry.txHash })
  }

  /** Re-read the row's epoch before an epoch-carrying write — a deep reorg may have re-demoted it. */
  private async refreshEpoch(entry: WatchEntry): Promise<void> {
    const target = entry.txHash.toLowerCase()
    const rows = await this.getStore().getTransactions()
    const row = rows.find((tx) => (tx.txHash ?? "").toLowerCase() === target)
    if (row?.reorgEpoch !== undefined) entry.reorgEpoch = row.reorgEpoch
  }

  private async reconfirm(
    entry: WatchEntry,
    blockNumber?: number,
    blockHash?: string,
  ): Promise<void> {
    await this.writeAnchor(entry, blockNumber, blockHash, undefined)
    entry.anchorVerified = entry.blockNumber !== undefined
    await this.refreshEpoch(entry)
    await this.getStore().updateByTxHash(
      entry.txHash,
      QueueStatus.SUCCESS,
      this.now(),
      entry.reorgEpoch,
    )
    const hadAlerted = entry.alerted
    entry.demoted = false
    entry.alerted = false
    entry.graceDeadline = undefined
    this.emit({
      type: "re-confirmed",
      txHash: entry.txHash,
      hadAlerted,
      reorgEpoch: entry.reorgEpoch,
    })
  }

  private async resolveFailed(entry: WatchEntry): Promise<void> {
    if (entry.demoted) {
      await this.refreshEpoch(entry)
      await this.getStore().updateByTxHash(
        entry.txHash,
        QueueStatus.FAILED,
        this.now(),
        entry.reorgEpoch,
      )
    } else {
      const result = await this.getStore().demoteByTxHash(entry.txHash, { terminal: "failed" })
      if (result.reorgEpoch !== undefined) entry.reorgEpoch = result.reorgEpoch
    }
    entry.alerted = true
    this.emit({ type: "failed", txHash: entry.txHash, reorgEpoch: entry.reorgEpoch })
    // Dropped records are not live-polled between reconciles
    this.untrack(entry.txHash)
  }

  private async updateHealthy(
    entry: WatchEntry,
    tier: L2TxTier,
    blockNumber?: number,
    blockHash?: string,
  ): Promise<void> {
    const anchorMissing = entry.blockNumber === undefined && blockNumber !== undefined
    const tierChanged = entry.tier !== tier
    if (anchorMissing || tierChanged) {
      await this.writeAnchor(
        entry,
        blockNumber ?? entry.blockNumber,
        blockHash ?? entry.blockHash,
        tier,
      )
    }
    // the receipt just placed this tx at this anchor: tips may advance it from here
    entry.anchorVerified = entry.blockNumber !== undefined
  }

  /** Persist anchor (+ optional tier) on the row and mirror onto the entry. */
  private async writeAnchor(
    entry: WatchEntry,
    blockNumber?: number,
    blockHash?: string,
    tier?: L2TxTier,
  ): Promise<void> {
    entry.blockNumber = blockNumber ?? entry.blockNumber
    entry.blockHash = blockHash ?? entry.blockHash
    if (tier !== undefined) entry.tier = tier
    const target = entry.txHash.toLowerCase()
    await this.getStore().updateTransaction(
      (tx) => (tx.txHash ?? "").toLowerCase() === target,
      (tx) => {
        if (blockNumber !== undefined) tx.blockNumber = blockNumber
        if (blockHash !== undefined) tx.blockHash = blockHash
        if (tier !== undefined) tx.tier = tier
      },
    )
  }

  /** The caller just re-fetched the receipt; only a still-not-re-included entry alerts. */
  private checkGraceExpiry(entry: WatchEntry): void {
    if (!entry.demoted || entry.graceDeadline === undefined) return
    if (this.now() < entry.graceDeadline) return
    entry.graceDeadline = undefined
    entry.alerted = true
    this.emit({ type: "grace-expired", txHash: entry.txHash, reorgEpoch: entry.reorgEpoch })
  }

  private emit(outcome: ConfirmationOutcome): void {
    for (const listener of this.listeners) {
      try {
        listener(outcome)
      } catch (err) {
        console.warn("[ConfirmationTracker] listener threw:", err)
      }
    }
  }
}
