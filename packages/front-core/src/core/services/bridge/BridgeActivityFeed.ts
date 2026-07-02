/**
 * ActivityFeed — Unified subscribe-able stream of activity items.
 *
 * The Activity tab and linked-wallet detail screen need one chronological feed
 * across multiple domains. Bridge deposits/withdrawals are the first sources;
 * paylink, P2P, and request sources can be added by widening ActivityItem
 * instead of introducing parallel feeds that every consumer must subscribe to.

 *
 * Eventually-consistent by construction — the stores persist independently
 * via single-key IStorageAdapter writes; there is no cross-store atomic
 * transaction. Snapshot consistency within a single render is not required
 * by any current consumer.
 */

import type { DepositRecord, DepositStorage } from "../deposits/DepositStorage"
import type { SIPADepositRecord, SIPADepositStore } from "../deposits/SIPADepositStore"
import type { WithdrawalRecord } from "./types"
import type { WithdrawalStorage } from "./WithdrawalStorage"

export type BridgeActivityItem =
  | { kind: "bridge.deposit"; record: DepositRecord }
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
  private deposits: DepositStorage
  private withdrawals: WithdrawalStorage
  private sipaDeposits: SIPADepositStore | null
  private changedListeners = new Set<ChangedListener>()
  private unsubDeposits: (() => void) | null = null
  private unsubWithdrawals: (() => void) | null = null
  private unsubSipaDeposits: (() => void) | null = null

  private constructor(
    deposits: DepositStorage,
    withdrawals: WithdrawalStorage,
    sipaDeposits: SIPADepositStore | null,
  ) {
    this.deposits = deposits
    this.withdrawals = withdrawals
    this.sipaDeposits = sipaDeposits
  }

  /**
   * Singleton accessor. First call must supply both legacy stores; the SIPA
   * deposit store is an additive third source (callers not yet wired for it
   * keep the two-store feed). Subsequent calls return the same instance
   * regardless of arguments.
   */
  static get(
    deposits?: DepositStorage,
    withdrawals?: WithdrawalStorage,
    sipaDeposits?: SIPADepositStore,
  ): ActivityFeed {
    if (!ActivityFeed.instance) {
      if (!deposits || !withdrawals) {
        throw new Error(
          "First call to ActivityFeed.get() requires both DepositStorage and WithdrawalStorage",
        )
      }
      ActivityFeed.instance = new ActivityFeed(deposits, withdrawals, sipaDeposits ?? null)
    }
    return ActivityFeed.instance
  }

  /**
   * Returns the merged list newest-first. Every store is read at call time,
   * so this is always up to date with whatever each store has persisted.
   */
  list(): ActivityItem[] {
    const items: ActivityItem[] = [
      ...this.deposits.list().map<ActivityItem>((record) => ({ kind: "bridge.deposit", record })),
      ...(this.sipaDeposits
        ?.list()
        .map<ActivityItem>((record) => ({ kind: "bridge.sipaDeposit", record })) ?? []),
      ...this.withdrawals
        .list()
        .map<ActivityItem>((record) => ({ kind: "bridge.withdrawal", record })),
    ]
    items.sort((a, b) => itemStartTime(b) - itemStartTime(a))
    return items
  }

  /**
   * Subscribe to merged-feed changes. Fires when any store emits
   * onListChanged. Returns an unsubscribe function; the aggregator stays
   * lazily connected to the stores for the lifetime of the process.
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
    if (!this.unsubSipaDeposits && this.sipaDeposits) {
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
  return (
    item.kind === "bridge.deposit" ||
    item.kind === "bridge.sipaDeposit" ||
    item.kind === "bridge.withdrawal"
  )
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
 * wallet); the legacy kinds keep their L1 wallet address.
 */
export function itemWalletAddress(item: BridgeActivityItem): string {
  const raw =
    item.kind === "bridge.deposit"
      ? item.record.walletAddress
      : item.kind === "bridge.sipaDeposit"
      ? item.record.recipientL2Address
      : item.record.recipient
  return raw?.toLowerCase() ?? ""
}

/**
 * Provider slug for the bridge item. SIPA deposits live in the reserved
 * `sipa` namespace; the legacy kinds read `record.walletProvider` and
 * default to `"unknown"` for records that haven't been backfilled yet (the
 * migration is best-effort and per-record skips already-set fields). Pair
 * with `itemWalletAddress` to build the composite group key.
 */
export function itemWalletProvider(item: BridgeActivityItem): string {
  if (item.kind === "bridge.sipaDeposit") return SIPA_GROUP_PROVIDER
  return item.record.walletProvider ?? "unknown"
}
