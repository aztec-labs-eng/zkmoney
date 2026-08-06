// Characterization of the mobile request store: persisted key + JSON shape,
// kind migrate-on-read, dedup, and the monotonic status guard. Guards the
// delegation to front-core's RequestStorage — must pass unchanged before and
// after that rewire.
import { beforeEach, describe, expect, it, vi } from "vitest"

const store = new Map<string, string>()
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (k: string) => store.get(k) ?? null),
    setItem: vi.fn(async (k: string, v: string) => void store.set(k, v)),
    removeItem: vi.fn(async (k: string) => void store.delete(k)),
  },
}))

import { RequestStorage } from "../../src/utils/requestStorage"
import type { PaymentRequest } from "../../src/utils/requestStorage"

const STORAGE_KEY = "obsidion.payment-requests.v1"

const base: PaymentRequest = {
  id: "req-1",
  contactTag: "Alice",
  amount: 10,
  asset: "BOLD",
  direction: "outgoing",
  status: "pending",
  createdAt: 1,
}

describe("requestStorage characterization", () => {
  beforeEach(() => store.clear())

  it("persists under the versioned key with a { requests: [...] } shape", async () => {
    await RequestStorage.add(base)
    const raw = store.get(STORAGE_KEY)
    expect(raw).toBeDefined()
    expect(JSON.parse(raw!)).toEqual({ requests: [base] })
  })

  it("migrates rows without `kind` to \"contact\" on read", async () => {
    store.set(STORAGE_KEY, JSON.stringify({ requests: [base] }))
    const [row] = await RequestStorage.list()
    expect(row.kind).toBe("contact")
  })

  it("returns [] on missing, corrupt, or malformed payloads", async () => {
    expect(await RequestStorage.list()).toEqual([])
    store.set(STORAGE_KEY, "not json")
    expect(await RequestStorage.list()).toEqual([])
    store.set(STORAGE_KEY, JSON.stringify({ requests: "nope" }))
    expect(await RequestStorage.list()).toEqual([])
  })

  it("addIfAbsent dedups on id", async () => {
    expect(await RequestStorage.addIfAbsent(base)).toEqual({ inserted: true })
    expect(await RequestStorage.addIfAbsent({ ...base, amount: 99 })).toEqual({ inserted: false })
    expect(await RequestStorage.list()).toHaveLength(1)
  })

  it("listForContact matches tags case-insensitively", async () => {
    await RequestStorage.add(base)
    await RequestStorage.add({ ...base, id: "req-2", contactTag: "bob" })
    const rows = await RequestStorage.listForContact("alice")
    expect(rows.map((r) => r.id)).toEqual(["req-1"])
  })

  it("findById returns the row or null", async () => {
    await RequestStorage.add(base)
    expect((await RequestStorage.findById("req-1"))?.id).toBe("req-1")
    expect(await RequestStorage.findById("nope")).toBeNull()
  })

  it("applyStatus enforces the monotonic guard", async () => {
    await RequestStorage.add(base)
    // Same status is a no-op.
    expect(await RequestStorage.applyStatus("req-1", "pending")).toEqual({ applied: false })
    // pending -> declined ok.
    expect(await RequestStorage.applyStatus("req-1", "declined")).toEqual({ applied: true })
    // declined -> cancelled blocked (non-fulfilled only reachable from pending).
    expect(await RequestStorage.applyStatus("req-1", "cancelled")).toEqual({ applied: false })
    // fulfilled wins from any non-fulfilled state, and is terminal.
    expect(await RequestStorage.applyStatus("req-1", "fulfilled")).toEqual({ applied: true })
    expect(await RequestStorage.applyStatus("req-1", "fulfilled")).toEqual({ applied: false })
    expect(await RequestStorage.applyStatus("req-1", "pending")).toEqual({ applied: false })
    // Unknown id.
    expect(await RequestStorage.applyStatus("nope", "declined")).toEqual({ applied: false })
  })

  it("setStatusWithTxHash records the fulfillment tx hash", async () => {
    await RequestStorage.add(base)
    await RequestStorage.setStatusWithTxHash("req-1", "fulfilled", "0xabc")
    const row = await RequestStorage.findById("req-1")
    expect(row).toMatchObject({ status: "fulfilled", fulfillmentTxHash: "0xabc" })
  })

  it("setStatus applies under the same guard", async () => {
    await RequestStorage.add({ ...base, status: "fulfilled" })
    await RequestStorage.setStatus("req-1", "declined")
    expect((await RequestStorage.findById("req-1"))?.status).toBe("fulfilled")
  })

  it("remove drops only the matching row", async () => {
    await RequestStorage.add(base)
    await RequestStorage.add({ ...base, id: "req-2" })
    await RequestStorage.remove("req-1")
    expect((await RequestStorage.list()).map((r) => r.id)).toEqual(["req-2"])
  })
})
