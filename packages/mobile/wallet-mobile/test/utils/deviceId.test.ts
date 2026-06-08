/**
 * Unit tests for `getDeviceId` (Fix 10). The stable per-install id backs the
 * QR-handshake blob store's per-device spam cap, so the load-bearing
 * guarantees are: (a) it persists to AsyncStorage on first call, (b) it
 * returns the SAME value across calls (in-module memo + persisted read), and
 * (c) it satisfies the server's `deviceIdSchema` (>= 8 alnum chars).
 *
 * AsyncStorage is mocked with an in-memory map; `crypto.getRandomValues` is
 * stubbed so the generated id is deterministic. `vi.resetModules()` between
 * tests clears the module-level memo so each case exercises a fresh import.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const store = new Map<string, string>()

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => store.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      store.set(key, value)
    }),
  },
}))

beforeEach(() => {
  store.clear()
  vi.resetModules()
  // Deterministic randomness so the generated hex id is predictable.
  vi.stubGlobal("crypto", {
    getRandomValues: (arr: Uint8Array) => {
      for (let i = 0; i < arr.length; i++) arr[i] = i + 1
      return arr
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("getDeviceId", () => {
  it("generates, persists, and returns a >=8-char alnum id on first call", async () => {
    const { getDeviceId } = await import("../../src/utils/deviceId")
    const id = await getDeviceId()

    expect(id.length).toBeGreaterThanOrEqual(8)
    expect(id).toMatch(/^[A-Za-z0-9._-]+$/) // satisfies server deviceIdSchema
    // 16 bytes [1..16] → 32 hex chars.
    expect(id).toBe("0102030405060708090a0b0c0d0e0f10")
    // Persisted under the versioned key.
    expect(store.get("obsidion.device-id.v1")).toBe(id)
  })

  it("returns the SAME value across calls (memoized + persisted)", async () => {
    const { getDeviceId } = await import("../../src/utils/deviceId")
    const a = await getDeviceId()
    const b = await getDeviceId()
    expect(a).toBe(b)
  })

  it("reuses an already-persisted id instead of minting a new one", async () => {
    store.set("obsidion.device-id.v1", "pre-existing-device-id")
    const { getDeviceId } = await import("../../src/utils/deviceId")
    expect(await getDeviceId()).toBe("pre-existing-device-id")
  })

  it("concurrent first calls share one in-flight read (single persisted value)", async () => {
    const { getDeviceId } = await import("../../src/utils/deviceId")
    const [a, b] = await Promise.all([getDeviceId(), getDeviceId()])
    expect(a).toBe(b)
    expect(store.get("obsidion.device-id.v1")).toBe(a)
  })
})
