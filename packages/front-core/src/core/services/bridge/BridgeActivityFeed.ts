/**
 * ActivityFeed — Unified subscribe-able stream of activity items.
 *
 * The Activity tab and linked-wallet detail screen need one chronological feed
 * across multiple domains. The bridge sources are SIPA deposits and L2→L1
 * withdrawals; paylink, P2P, and request sources can be added by widening
 * ActivityItem instead of introducing parallel feeds that every consumer must
 * subscribe to.
 *
 * Eventually-consistent by construction — each store persists independently
 * via single-key IStorageAdapter writes. Snapshot consistency within a single
 * render is not required by any current consumer.
 */

import type { SIPADepositRecord, SIPADepositStore } from "../deposits/SIPADepositStore"
import type { WithdrawalRecord } from "./types"
import type { WithdrawalStorage } from "./WithdrawalStorage"
import { logger } from "src/utils/logger"

export type BridgeActivityItem =
  | { kind: "bridge.sipaDeposit"; record: SIPADepositRecord }
  | { kind: "bridge.withdrawal"; record: WithdrawalRecord }

/**
 * Reserved provider namespace for SIPA deposit items: their counterparty is
 * not a linked L1 wallet, so they group under the recipient's own identity
 * (`sipa:<recipientL2AddressLower>`) instead of a `provider:address` thread.
 */
export const SIPA_GROUP_PROVIDER = "sipa"

export type TransferActivityItem = {
  kind: "p2p" | "paylink" | "request"
  startTime: number
  endTime?: number
  sourceId: string
}

export type ActivityItem = BridgeActivityItem | TransferActivityItem

export type BridgeItem = BridgeActivityItem

type ChangedListener = (items: ActivityItem[]) => void

export class ActivityFeed {
  private static instance: ActivityFeed | null = null
  private sipaDeposits: SIPADepositStore
  private withdrawals: WithdrawalStorage | null
  private changedListeners = new Set<ChangedListener>()
  private unsubSipaDeposits: (() => void) | null = null
  private unsubWithdrawals: (() => void) | null = null

  private constructor(sipaDeposits: SIPADepositStore, withdrawals: WithdrawalStorage | null) {
    this.sipaDeposits = sipaDeposits
    this.withdrawals = withdrawals
  }

  /**
   * Singleton accessor. The first call must supply the SIPA deposit store;
   * the withdrawal store is an additive second source (callers not yet wired
   * for it keep the SIPA-only feed). Subsequent calls return the same instance
   * regardless of arguments.
   */
  static get(sipaDeposits?: SIPADepositStore, withdrawals?: WithdrawalStorage): ActivityFeed {
    if (!ActivityFeed.instance) {
      if (!sipaDeposits) {
        throw new Error("First call to ActivityFeed.get() requires the SIPADepositStore")
      }
      ActivityFeed.instance = new ActivityFeed(sipaDeposits, withdrawals ?? null)
    }
    return ActivityFeed.instance
  }

  /**
   * Returns the merged list newest-first. Every store is read at call time, so
   * this is always up to date with whatever each store has persisted.
   */
  list(): ActivityItem[] {
    const items: ActivityItem[] = [
      ...this.sipaDeposits
        .list()
        .map<ActivityItem>((record) => ({ kind: "bridge.sipaDeposit", record })),
      ...(this.withdrawals
        ?.list()
        .map<ActivityItem>((record) => ({ kind: "bridge.withdrawal", record })) ?? []),
    ]
    items.sort((a, b) => itemStartTime(b) - itemStartTime(a))
    return items
  }

  /**
   * Subscribe to feed changes. Fires when any store emits onListChanged.
   * Returns an unsubscribe function; the aggregator stays lazily connected to
   * the stores for the lifetime of the process.
   */
  onChanged(listener: ChangedListener): () => void {
    this.changedListeners.add(listener)
    this.ensureSubscribed()
    return () => {
      this.changedListeners.delete(listener)
    }
  }

  private ensureSubscribed(): void {
    if (!this.unsubSipaDeposits) {
      this.unsubSipaDeposits = this.sipaDeposits.onListChanged(() => this.emit())
    }
    if (!this.unsubWithdrawals && this.withdrawals) {
      this.unsubWithdrawals = this.withdrawals.onListChanged(() => this.emit())
    }
  }

  private emit(): void {
    const snapshot = this.list()
    for (const listener of this.changedListeners) {
      try {
        listener(snapshot)
      } catch (err) {
        logger.warn("[ActivityFeed] listener error:", err)
      }
    }
  }
}

export const BridgeActivityFeed = ActivityFeed

export function itemStartTime(item: ActivityItem): number {
  if ("record" in item) return item.record.startTime
  return item.startTime
}

export function itemEndTime(item: ActivityItem): number | undefined {
  if ("record" in item) return item.record.endTime
  return item.endTime
}

export function isBridgeActivityItem(item: ActivityItem): item is BridgeActivityItem {
  return item.kind === "bridge.sipaDeposit" || item.kind === "bridge.withdrawal"
}

export function bridgeItemStartTime(item: BridgeActivityItem): number {
  return item.record.startTime
}

export function bridgeItemEndTime(item: BridgeActivityItem): number | undefined {
  return item.record.endTime
}

/**
 * Normalize the identity-address component of the record kind. SIPA deposits
 * key off the recipient's own L2 account (their counterparty is not a linked
 * wallet); withdrawals key off the destination L1 recipient.
 */
export function itemWalletAddress(item: BridgeActivityItem): string {
  const raw =
    item.kind === "bridge.sipaDeposit" ? item.record.recipientL2Address : item.record.recipient
  return raw?.toLowerCase() ?? ""
}

/**
 * Provider slug for the bridge item. SIPA deposits live in the reserved `sipa`
 * namespace; withdrawals read `record.walletProvider` and default to
 * `"unknown"` (user-pasted recipients have no counterparty context).
 */
export function itemWalletProvider(item: BridgeActivityItem): string {
  if (item.kind === "bridge.sipaDeposit") return SIPA_GROUP_PROVIDER
  return item.record.walletProvider ?? "unknown"
}
