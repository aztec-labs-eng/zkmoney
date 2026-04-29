/**
 * BridgeActivityFeed — Unified subscribe-able stream of deposits + withdrawals.
 *
 * The Activity tab and the linked-wallet (WalletHistory) detail screen both
 * want a single chronological feed that interleaves both flows. Rather than
 * each consumer subscribing to DepositStorage and WithdrawalStorage directly and
 * merging ad-hoc in the view layer, this aggregator centralizes the merge
 * and exposes the store-shaped subscription API (onChanged returns an
 * unsubscribe function).
 *
 * Eventually-consistent by construction — both stores persist independently
 * via single-key IStorageAdapter writes; there is no cross-store atomic
 * transaction. Snapshot consistency within a single render is not required
 * by any current consumer.
 */

import type { DepositRecord, DepositStorage } from "../deposits/DepositStorage"
import type { WithdrawalRecord } from "./types"
import type { WithdrawalStorage } from "./WithdrawalStorage"

export type BridgeItem =
  | { kind: "deposit"; record: DepositRecord }
  | { kind: "withdrawal"; record: WithdrawalRecord }

type ChangedListener = (items: BridgeItem[]) => void

export class BridgeActivityFeed {
  private static instance: BridgeActivityFeed | null = null
  private deposits: DepositStorage
  private withdrawals: WithdrawalStorage
  private changedListeners = new Set<ChangedListener>()
  private unsubDeposits: (() => void) | null = null
  private unsubWithdrawals: (() => void) | null = null

  private constructor(deposits: DepositStorage, withdrawals: WithdrawalStorage) {
    this.deposits = deposits
    this.withdrawals = withdrawals
  }

  /**
   * Singleton accessor. First call must supply both stores; subsequent calls
   * return the same instance regardless of arguments.
   */
  static get(deposits?: DepositStorage, withdrawals?: WithdrawalStorage): BridgeActivityFeed {
    if (!BridgeActivityFeed.instance) {
      if (!deposits || !withdrawals) {
        throw new Error(
          "First call to BridgeActivityFeed.get() requires both DepositStorage and WithdrawalStorage",
        )
      }
      BridgeActivityFeed.instance = new BridgeActivityFeed(deposits, withdrawals)
    }
    return BridgeActivityFeed.instance
  }

  /**
   * Returns the merged list newest-first. Both stores are read at call time,
   * so this is always up to date with whatever each store has persisted.
   */
  list(): BridgeItem[] {
    const items: BridgeItem[] = [
      ...this.deposits.list().map<BridgeItem>((record) => ({ kind: "deposit", record })),
      ...this.withdrawals.list().map<BridgeItem>((record) => ({ kind: "withdrawal", record })),
    ]
    items.sort((a, b) => itemStartTime(b) - itemStartTime(a))
    return items
  }

  /**
   * Subscribe to merged-feed changes. Fires when either store emits
   * onListChanged. Returns an unsubscribe function; the aggregator stays
   * lazily connected to both stores for the lifetime of the process.
   */
  onChanged(listener: ChangedListener): () => void {
    this.changedListeners.add(listener)
    this.ensureSubscribed()
    return () => {
      this.changedListeners.delete(listener)
    }
  }

  private ensureSubscribed(): void {
    if (!this.unsubDeposits) {
      this.unsubDeposits = this.deposits.onListChanged(() => this.emit())
    }
    if (!this.unsubWithdrawals) {
      this.unsubWithdrawals = this.withdrawals.onListChanged(() => this.emit())
    }
  }

  private emit(): void {
    const snapshot = this.list()
    for (const listener of this.changedListeners) {
      try {
        listener(snapshot)
      } catch (err) {
        console.warn("[BridgeActivityFeed] listener error:", err)
      }
    }
  }
}

export function itemStartTime(item: BridgeItem): number {
  return item.record.startTime
}

export function itemEndTime(item: BridgeItem): number | undefined {
  return item.record.endTime
}

/** Normalize the L1 address component of either record kind. */
export function itemWalletAddress(item: BridgeItem): string {
  const raw =
    item.kind === "deposit" ? item.record.walletAddress : item.record.recipient
  return raw?.toLowerCase() ?? ""
}
