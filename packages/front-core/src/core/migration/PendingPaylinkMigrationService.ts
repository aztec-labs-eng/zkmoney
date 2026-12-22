import {
  isPaylinkTransaction,
  type PaylinkTransaction,
  type Transaction,
} from "../../types/transactions"
import { bestEffort, WalletError } from "../../engine/errors"
import { notElsewhere } from "../../types/networkStamp"
import type { Notifications } from "../../engine/notifications/notifications"
import type {
  PendingPaylinkMigrationStore,
  PendingPaylinkMigrationRecord,
} from "./PendingPaylinkMigrationStore"
import type { CheckSpent } from "../services/paylink/PaylinkClaimReconciler"
import { paylinkRefundEligibility } from "../services/paylink/refundParamsFromRow"

export function paylinkReclaimableNotificationId(txHash: string): string {
  return `paylink:reclaimable:${txHash.toLowerCase()}`
}

export interface PendingPaylinkMigrationServiceDeps {
  store: PendingPaylinkMigrationStore
  notifications: Pick<Notifications, "has" | "record" | "retract">
  accountTransactions: () => Promise<readonly Transaction[] | null>
  checkSpent?: CheckSpent
  ownsStorage?: () => boolean
  now: () => number
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const storeWork = new WeakMap<PendingPaylinkMigrationStore, Promise<unknown>>()

function exclusive<T>(store: PendingPaylinkMigrationStore, work: () => Promise<T>): Promise<T> {
  const run = (storeWork.get(store) ?? Promise.resolve()).then(work, work)
  storeWork.set(store, Promise.allSettled([run]))
  return run
}

export class PendingPaylinkMigrationService {
  private readonly now: () => number

  constructor(private readonly deps: PendingPaylinkMigrationServiceDeps) {
    this.now = deps.now
  }

  recordPending(rows: PaylinkTransaction[], networkId: string): Promise<void> {
    return this.exclusive(() => this.record(rows, networkId), undefined)
  }

  private async record(rows: PaylinkTransaction[], networkId: string): Promise<void> {
    const { store } = this.deps
    await store.load()
    const nowMs = this.now()
    for (const row of rows) {
      if (!row.txHash || row.untilClaimable == null) continue
      const existing = store.get(row.txHash)
      if (existing && existing.status !== "resolved") continue
      this.assertOwner()
      await store.set({
        txHash: row.txHash,
        untilClaimable: row.untilClaimable,
        tokenAddress: row.tokenAddress,
        networkId: networkId.toLowerCase(),
        flavor: row.flavor,
        status: "waiting",
        detectedAtMs: nowMs,
        updatedAtMs: nowMs,
      })
    }
  }

  retire(txHashes: readonly string[]): Promise<void> {
    return this.exclusive(async () => {
      const { store, notifications } = this.deps
      await store.load()
      for (const txHash of txHashes) {
        this.assertOwner()
        await store.remove(txHash)
        this.assertOwner()
        await notifications.retract(paylinkReclaimableNotificationId(txHash))
      }
    }, undefined)
  }

  reconcile(nowSec: number, networkId: string): Promise<PendingPaylinkMigrationRecord[]> {
    return this.exclusive(() => this.rederive(nowSec, networkId), [])
  }

  private exclusive<T>(work: () => Promise<T>, dropped: T): Promise<T> {
    return exclusive(this.deps.store, async () => {
      try {
        this.assertOwner()
        return await work()
      } catch (err) {
        if (err instanceof WalletError && err.code === "account.changed") return dropped
        throw err
      }
    })
  }

  private assertOwner(): void {
    if (this.deps.ownsStorage?.() === false) throw new WalletError("account.changed")
  }

  private async rederive(
    nowSec: number,
    networkId: string,
  ): Promise<PendingPaylinkMigrationRecord[]> {
    const { store } = this.deps
    await store.load()
    const transactions = await bestEffort("storage.unavailable", this.deps.accountTransactions())
    if (!transactions) return store.list()
    const rowsByHash = new Map(
      transactions.filter(isPaylinkTransaction).map((row) => [row.txHash?.toLowerCase(), row]),
    )

    for (const record of store.list()) {
      if (record.status === "resolved") continue
      if (!notElsewhere(record, networkId)) continue
      const row = rowsByHash.get(record.txHash.toLowerCase())
      const next = row ? this.derive(record, row, nowSec) : this.resolved(record, "unavailable")
      if (next.status !== record.status) {
        this.assertOwner()
        await store.set(next)
      }
      if (next.status === "claimable" && row) await this.notify(next, row)
    }
    return store.list()
  }

  private async notify(
    record: PendingPaylinkMigrationRecord,
    row: PaylinkTransaction,
  ): Promise<void> {
    const { store, notifications, checkSpent } = this.deps
    const id = paylinkReclaimableNotificationId(row.txHash)
    if (await notifications.has(id)) return
    if (!checkSpent) return
    const spent = (await bestEffort("paylink.statusUnread", checkSpent([row])))?.get(row.txHash)
    if (spent === undefined) return
    this.assertOwner()
    if (spent) {
      await store.set(this.resolved(record, "claimed"))
      return
    }
    await bestEffort(
      "unknown",
      notifications.record({
        id,
        at: this.now(),
        kind: "reclaimable",
        data: { txHash: row.txHash },
      }),
    )
  }

  private derive(
    record: PendingPaylinkMigrationRecord,
    row: PaylinkTransaction,
    nowSec: number,
  ): PendingPaylinkMigrationRecord {
    const { eligible, reason } = paylinkRefundEligibility(row, nowSec)
    if (eligible) return { ...record, status: "claimable", updatedAtMs: this.now() }
    if (reason === "within-window") return record
    return this.resolved(record, reason ?? "unavailable")
  }

  private resolved(
    record: PendingPaylinkMigrationRecord,
    resolvedReason: NonNullable<PendingPaylinkMigrationRecord["resolvedReason"]>,
  ): PendingPaylinkMigrationRecord {
    return { ...record, status: "resolved", resolvedReason, updatedAtMs: this.now() }
  }
}
