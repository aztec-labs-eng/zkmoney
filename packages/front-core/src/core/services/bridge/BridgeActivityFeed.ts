/**
 * ActivityFeed — Unified subscribe-able stream of activity items.
 *
 * The Activity tab and linked-wallet detail screen need one chronological feed
 * across multiple domains. SIPA deposits are the only bridge source since the
 * legacy CREATE2 deposit and withdrawal stacks were removed; paylink, P2P, and
 * request sources can be added by widening ActivityItem instead of introducing
 * parallel feeds that every consumer must subscribe to.
 *
 * Eventually-consistent by construction — the store persists independently
 * via single-key IStorageAdapter writes. Snapshot consistency within a single
 * render is not required by any current consumer.
 */

import type { SIPADepositRecord, SIPADepositStore } from "../deposits/SIPADepositStore"

export type BridgeActivityItem = { kind: "bridge.sipaDeposit"; record: SIPADepositRecord }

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
  private changedListeners = new Set<ChangedListener>()
  private unsubSipaDeposits: (() => void) | null = null

  private constructor(sipaDeposits: SIPADepositStore) {
    this.sipaDeposits = sipaDeposits
  }

  /**
   * Singleton accessor. The first call must supply the SIPA deposit store;
   * subsequent calls return the same instance regardless of arguments.
   */
  static get(sipaDeposits?: SIPADepositStore): ActivityFeed {
    if (!ActivityFeed.instance) {
      if (!sipaDeposits) {
        throw new Error("First call to ActivityFeed.get() requires the SIPADepositStore")
      }
      ActivityFeed.instance = new ActivityFeed(sipaDeposits)
    }
    return ActivityFeed.instance
  }

  /**
   * Returns the list newest-first. The store is read at call time, so this is
   * always up to date with whatever it has persisted.
   */
  list(): ActivityItem[] {
    const items: ActivityItem[] = this.sipaDeposits
      .list()
      .map<ActivityItem>((record) => ({ kind: "bridge.sipaDeposit", record }))
    items.sort((a, b) => itemStartTime(b) - itemStartTime(a))
    return items
  }

  /**
   * Subscribe to feed changes. Fires when the store emits onListChanged.
   * Returns an unsubscribe function; the aggregator stays lazily connected to
   * the store for the lifetime of the process.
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
  }

  private emit(): void {
    const snapshot = this.list()
    for (const listener of this.changedListeners) {
      try {
        listener(snapshot)
      } catch (err) {
        console.warn("[ActivityFeed] listener error:", err)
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
  return item.kind === "bridge.sipaDeposit"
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
 * wallet).
 */
export function itemWalletAddress(item: BridgeActivityItem): string {
  return item.record.recipientL2Address?.toLowerCase() ?? ""
}

/** Provider slug for the bridge item — always the reserved `sipa` namespace. */
export function itemWalletProvider(item: BridgeActivityItem): string {
  return SIPA_GROUP_PROVIDER
}
