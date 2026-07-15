import { beforeEach, describe, expect, it, vi } from "vitest"

// In-memory AsyncStorage so the marker's account-keyed set/clear/read is exercised without a bridge.
const store = new Map<string, string>()
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => store.get(k) ?? null,
    setItem: async (k: string, v: string) => void store.set(k, v),
  },
}))

import {
  clearAddressUpdatePending,
  isAddressUpdatePending,
  runInFlowAddressUpdate,
  setAddressUpdatePending,
} from "../../src/migration/addressUpdatePending"

const A = "0xAAaA"
const B = "0xBBbB"

describe("addressUpdatePending", () => {
  beforeEach(() => store.clear())

  it("marks an account pending, scoped to that account", async () => {
    await setAddressUpdatePending(A)
    expect(await isAddressUpdatePending(A)).toBe(true)
    expect(await isAddressUpdatePending(B)).toBe(false)
  })

  it("is case-insensitive on the account address", async () => {
    await setAddressUpdatePending(A.toLowerCase())
    expect(await isAddressUpdatePending(A.toUpperCase())).toBe(true)
  })

  it("clears only the named account", async () => {
    await setAddressUpdatePending(A)
    await setAddressUpdatePending(B)
    await clearAddressUpdatePending(A)
    expect(await isAddressUpdatePending(A)).toBe(false)
    expect(await isAddressUpdatePending(B)).toBe(true)
  })

  it("set is idempotent; clear on an absent account is a no-op", async () => {
    await setAddressUpdatePending(A)
    await setAddressUpdatePending(A)
    await clearAddressUpdatePending(B)
    expect(JSON.parse(store.get("@obsidion/migration/addressUpdatePending")!)).toEqual(["0xaaaa"])
  })

  it("reads corrupt/absent storage as not-pending", async () => {
    expect(await isAddressUpdatePending(A)).toBe(false)
    store.set("@obsidion/migration/addressUpdatePending", "{not json")
    expect(await isAddressUpdatePending(A)).toBe(false)
  })
})

describe("runInFlowAddressUpdate", () => {
  beforeEach(() => store.clear())

  it("on success: updatingAddress → null, marker cleared", async () => {
    await setAddressUpdatePending(A) // a prior failed attempt left it pending
    const phases: unknown[] = []
    await runInFlowAddressUpdate({
      account: A,
      update: async () => {},
      onPhase: (p) => phases.push(p),
    })
    expect(phases).toEqual(["updatingAddress", null])
    expect(await isAddressUpdatePending(A)).toBe(false)
  })

  it("on failure: updatingAddress → addressUpdatePending, marker set, never throws (R3)", async () => {
    const phases: unknown[] = []
    await expect(
      runInFlowAddressUpdate({
        account: A,
        update: async () => {
          throw new Error("passkey dismissed")
        },
        onPhase: (p) => phases.push(p),
      }),
    ).resolves.toBeUndefined()
    expect(phases).toEqual(["updatingAddress", "addressUpdatePending"])
    expect(await isAddressUpdatePending(A)).toBe(true)
  })
})
