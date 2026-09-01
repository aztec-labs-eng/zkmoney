import { describe, expect, it } from "vitest"

import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"
import { AppNotificationStore } from "../../src/core/services/notifications/AppNotificationStore"
import { PendingPaylinkMigrationStore } from "../../src/core/services/paylink/PendingPaylinkMigrationStore"
import { PendingPaylinkMigrationService } from "../../src/core/services/paylink/PendingPaylinkMigrationService"
import type { PaylinkTransaction, Transaction } from "../../src/types"

const NOW_MS = 1_700_000_000_000
const FROM = 1_000
const UNTIL = 2_000

const row = (overrides: Partial<PaylinkTransaction> = {}): PaylinkTransaction =>
  ({
    action: "Pay To Email",
    emailPaymentAction: "Pay To Email",
    flavor: "direct",
    token: {
      name: "DAI",
      symbol: "DAI",
      decimals: 6,
      logo: "",
      price: 1,
      address: "0xt",
      amount: 5,
    },
    timestamp: NOW_MS - 1000,
    status: "success",
    txHash: "0xRow",
    paylink: "https://x/#frag",
    taggingSecret: "0xtag",
    tokenAddress: "0xhistoric",
    fromClaimable: FROM,
    untilClaimable: UNTIL,
    ...overrides,
  } as PaylinkTransaction)

function build(rows: Transaction[]) {
  const store = new PendingPaylinkMigrationStore(new InMemoryStorageAdapter())
  const notifications = new AppNotificationStore(new InMemoryStorageAdapter())
  const service = new PendingPaylinkMigrationService({
    store,
    notificationStore: notifications,
    accountTransactions: async () => rows,
    now: () => NOW_MS,
  })
  return { store, notifications, service, rows }
}

describe("PendingPaylinkMigrationService", () => {
  it("records a locked row as waiting and skips rows without a claim window", async () => {
    const { store, service } = build([])
    await service.recordLocked([row(), row({ txHash: "0xNoWindow", untilClaimable: undefined })])
    expect(store.list()).toEqual([
      expect.objectContaining({
        txHash: "0xRow",
        untilClaimable: UNTIL,
        status: "waiting",
        tokenAddress: "0xhistoric",
      }),
    ])
  })

  it("stays waiting inside the window and mints nothing", async () => {
    const { store, notifications, service } = build([row()])
    await service.recordLocked([row()])
    await service.reconcile(FROM + 10)
    expect(store.get("0xrow")!.status).toBe("waiting")
    expect(notifications.list()).toHaveLength(0)
  })

  it("flips to claimable past expiry and mints one reclaim notification, fire-once", async () => {
    const { store, notifications, service } = build([row()])
    await service.recordLocked([row()])
    await service.reconcile(UNTIL + 1)
    await service.reconcile(UNTIL + 2)
    expect(store.get("0xRow")!.status).toBe("claimable")
    const list = notifications.list()
    expect(list).toHaveLength(1)
    expect(list[0]!.title).toBe("Paylink ready to reclaim")
    expect(list[0]!.description).toContain("5 DAI")
    expect(list[0]!.target).toEqual({ type: "paylink.reclaimable", txHash: "0xRow" })
  })

  it("a stale probe never pulls a claimable record back to waiting", async () => {
    const { store, service } = build([row()])
    await service.recordLocked([row()])
    await service.reconcile(UNTIL + 1)
    await service.recordLocked([row()])
    expect(store.get("0xRow")!.status).toBe("claimable")
  })

  it("resolves silently when the recipient claimed while it waited", async () => {
    const rows = [row()]
    const { store, notifications, service } = build(rows)
    await service.recordLocked(rows as PaylinkTransaction[])
    rows[0] = row({ isClaimed: true })
    await service.reconcile(UNTIL + 1)
    expect(store.get("0xRow")).toMatchObject({ status: "resolved", resolvedReason: "claimed" })
    expect(notifications.list()).toHaveLength(0)
  })

  it("resolves a claimable record once its refund lands", async () => {
    const rows = [row()]
    const { store, service } = build(rows)
    await service.recordLocked(rows as PaylinkTransaction[])
    await service.reconcile(UNTIL + 1)
    rows[0] = row({ isRefunded: true })
    await service.reconcile(UNTIL + 2)
    expect(store.get("0xRow")).toMatchObject({ status: "resolved", resolvedReason: "refunded" })
  })

  it("resolves as unavailable when the row is gone", async () => {
    const rows: Transaction[] = [row()]
    const { store, service } = build(rows)
    await service.recordLocked(rows as PaylinkTransaction[])
    rows.length = 0
    await service.reconcile(FROM + 10)
    expect(store.get("0xRow")).toMatchObject({ status: "resolved", resolvedReason: "unavailable" })
  })

  it("survives a reload — records persist through the adapter", async () => {
    const adapter = new InMemoryStorageAdapter()
    const first = new PendingPaylinkMigrationStore(adapter)
    await first.set({
      txHash: "0xRow",
      untilClaimable: UNTIL,
      flavor: "direct",
      status: "waiting",
      detectedAtMs: NOW_MS,
      updatedAtMs: NOW_MS,
    })
    const second = new PendingPaylinkMigrationStore(adapter)
    await second.load()
    expect(second.get("0xrow")?.status).toBe("waiting")
  })
})
