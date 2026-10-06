import { describe, expect, it, vi } from "vitest"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import {
  SavingsMoveStore,
  type SavedSavingsMove,
} from "../../../src/core/services/earn/SavingsMoveStore"
const address = `0x${"11".repeat(20)}` as const
const field = `0x${"22".repeat(32)}` as const
const record = (id = "one"): SavedSavingsMove => ({
  version: 1,
  id,
  operationId: `op-${id}`,
  createdAt: 10,
  context: {
    chainId: 11155111,
    rollupVersion: "42",
    main: { portal: address, l2Token: field, fromBlock: "100" },
    savings: { portal: address, l2Token: field, fromBlock: "200" },
    factory: address,
    releaseExecutor: address,
    releaseBroadcaster: field,
    escrowBroadcaster: field,
    recoveryAccount: address,
  },
  move: {
    direction: "in",
    withdrawalLocalId: "withdrawal-1",
    escrow: address,
    nonce: field,
    recipientCommitment: field,
    amount: "1000000000000000000001",
    releaseTip: "1",
    escrowTip: "2",
  },
  portalCut: "3",
  sharePriceAtomic: "1000000000000000001",
})
describe("SavingsMoveStore", () => {
  it("preserves exact recovery inputs and old deployment context after reload", async () => {
    const storage = new InMemoryStorageAdapter()
    const store = new SavingsMoveStore(storage, "wallet:chain:rollup")
    await store.create(record())
    await store.reconcile("one", {
      deposit: { inboxIndex: "123", amount: "999999999999999999999", claimed: false },
    })
    const reloaded = new SavingsMoveStore(storage, "wallet:chain:rollup")
    await reloaded.load()
    expect(reloaded.get("one")?.context).toEqual(record().context)
    expect(reloaded.get("one")?.move).toEqual({
      ...record().move,
      deposit: { inboxIndex: "123", amount: "999999999999999999999", claimed: false },
    })
    const other = new SavingsMoveStore(storage, "another-wallet:chain:rollup")
    await other.load()
    expect(other.list()).toEqual([])
  })
  it("does not publish an intent when its durable write fails", async () => {
    const storage = new InMemoryStorageAdapter()
    const store = new SavingsMoveStore(storage, "wallet")
    const listener = vi.fn()
    store.onListChanged(listener)
    const write = vi.spyOn(storage, "setItem").mockRejectedValueOnce(new Error("disk full"))
    await expect(store.create(record())).rejects.toThrow("disk full")
    expect(store.list()).toEqual([])
    expect(listener).not.toHaveBeenCalled()
    await store.create(record())
    expect(write).toHaveBeenCalledTimes(2)
    expect(store.list()).toHaveLength(1)
  })
  it("serializes concurrent writes without losing another move and refuses duplicate burns", async () => {
    const storage = new InMemoryStorageAdapter()
    const store = new SavingsMoveStore(storage, "wallet")
    await Promise.all([store.create(record("one")), store.create(record("two"))])
    await expect(store.create(record("one"))).rejects.toThrow(/already exists/)
    const reloaded = new SavingsMoveStore(storage, "wallet")
    await reloaded.load()
    expect(
      reloaded
        .list()
        .map((r) => r.id)
        .sort(),
    ).toEqual(["one", "two"])
  })
  it("refuses to overwrite corrupt or newer storage", async () => {
    const storage = new InMemoryStorageAdapter()
    const store = new SavingsMoveStore(storage, "wallet")
    for (const raw of ["{broken", JSON.stringify([{ ...record(), version: 2 }])]) {
      await storage.setItem(store.storageKey, raw)
      await expect(store.create(record("new"))).rejects.toThrow()
      expect(await storage.getItem(store.storageKey)).toBe(raw)
    }
  })
  it("cannot be mutated through a caller's returned record", async () => {
    const storage = new InMemoryStorageAdapter()
    const store = new SavingsMoveStore(storage, "wallet")
    const original = record()
    await store.create(original)
    original.move.amount = "0"
    store.list()[0].context.main.fromBlock = "0"
    expect(store.get("one")?.move.amount).toBe("1000000000000000000001")
    expect(store.get("one")?.context.main.fromBlock).toBe("100")
  })
})
