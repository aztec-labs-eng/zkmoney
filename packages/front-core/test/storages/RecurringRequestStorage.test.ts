import { describe, it, expect } from "vitest"
import { RecurringRequestStorage, type RecurringRequest } from "../../src/index.js"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

function series(overrides: Partial<RecurringRequest> = {}): RecurringRequest {
  return {
    id: "0x" + "0a".repeat(31),
    direction: "incoming",
    contactTag: "alice",
    amount: 1500,
    asset: "DAI",
    amountAtomic: "1500000000",
    tokenDecimals: 6,
    interval: { unit: "month", every: 1 },
    startAt: Date.UTC(2026, 0, 1),
    status: "pending",
    createdAt: 1,
    ...overrides,
  }
}

describe("RecurringRequestStorage", () => {
  it("adds once per id, matching ids case-insensitively", async () => {
    const store = new RecurringRequestStorage(new InMemoryStorageAdapter())
    expect(await store.addIfAbsent(series())).toEqual({ inserted: true })
    expect(await store.addIfAbsent(series({ id: "0x" + "0A".repeat(31) }))).toEqual({
      inserted: false,
    })
    expect(await store.list()).toHaveLength(1)
    expect((await store.findById("0x" + "0A".repeat(31)))?.contactTag).toBe("alice")
  })

  it("records when the payer subscribed and when the series stopped", async () => {
    const store = new RecurringRequestStorage(new InMemoryStorageAdapter())
    await store.addIfAbsent(series())
    expect(await store.applyStatus(series().id, "active", 10)).toEqual({ applied: true })
    expect(await store.applyStatus(series().id, "active", 11)).toEqual({ applied: false })
    expect(await store.applyStatus(series().id, "cancelled", 20)).toEqual({ applied: true })
    expect(await store.findById(series().id)).toMatchObject({
      status: "cancelled",
      subscribedAt: 10,
      stoppedAt: 20,
    })
  })

  it("never leaves a stopped status", async () => {
    const store = new RecurringRequestStorage(new InMemoryStorageAdapter())
    await store.addIfAbsent(series())
    await store.applyStatus(series().id, "declined")
    for (const next of ["active", "cancelled", "pending"] as const) {
      expect(await store.applyStatus(series().id, next)).toEqual({ applied: false })
    }
    expect(await store.applyStatus("0x01", "active")).toEqual({ applied: false })
  })

  it("notifies listeners after writes", async () => {
    const store = new RecurringRequestStorage(new InMemoryStorageAdapter())
    let calls = 0
    const off = store.subscribe(() => calls++)
    await store.addIfAbsent(series())
    await store.applyStatus(series().id, "active")
    off()
    await store.applyStatus(series().id, "cancelled")
    expect(calls).toBe(2)
  })
})
