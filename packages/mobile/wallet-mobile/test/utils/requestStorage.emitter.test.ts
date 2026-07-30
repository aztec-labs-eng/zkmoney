import { beforeEach, describe, expect, it, vi } from "vitest"

const store = new Map<string, string>()
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (k: string) => store.get(k) ?? null),
    setItem: vi.fn(async (k: string, v: string) => void store.set(k, v)),
    removeItem: vi.fn(async (k: string) => void store.delete(k)),
  },
}))

import { RequestStorage, subscribeToRequestChanges } from "../../src/utils/requestStorage"

const baseRequest = {
  id: "req-1",
  contactTag: "alice",
  amount: 10,
  asset: "BOLD",
  direction: "incoming" as const,
  status: "pending" as const,
  createdAt: 1,
}

describe("request change emitter", () => {
  beforeEach(() => store.clear())

  it("notifies on add / applyStatus / remove, not on reads", async () => {
    const listener = vi.fn()
    const unsubscribe = subscribeToRequestChanges(listener)
    await RequestStorage.add(baseRequest)
    expect(listener).toHaveBeenCalledTimes(1)
    await RequestStorage.list()
    expect(listener).toHaveBeenCalledTimes(1)
    await RequestStorage.applyStatus("req-1", "declined")
    expect(listener).toHaveBeenCalledTimes(2)
    await RequestStorage.remove("req-1")
    expect(listener).toHaveBeenCalledTimes(3)
    unsubscribe()
    await RequestStorage.add({ ...baseRequest, id: "req-2" })
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it("does not notify when a guarded transition is a no-op", async () => {
    await RequestStorage.add({ ...baseRequest, status: "fulfilled" })
    const listener = vi.fn()
    subscribeToRequestChanges(listener)
    await RequestStorage.applyStatus(baseRequest.id, "declined") // fulfilled is terminal
    expect(listener).not.toHaveBeenCalled()
  })
})
