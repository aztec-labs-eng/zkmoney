// A Session as a later key's add reads it (`openKeyAdd`).
import { memoryStore } from "@obsidion/front-core/headless"
import { vi } from "vitest"

export const OWNER = "0x00000000000000000000000000000000000000aa"
export const ROOT = "aa".repeat(64)

/** A query entry's store over `value`, which counts its refreshes. */
const entry = <T>(value: T) => {
  const store = memoryStore(value)
  return Object.assign(store.readonly, { refresh: vi.fn(), set: store.set })
}

export const ONE_KEY = {
  status: "ready" as const,
  refreshing: false,
  value: {
    rows: [{ pubkeyHex: ROOT, label: "Sign-up" as const, signsHere: true }],
    authKeyCount: 1,
    owner: OWNER,
    session: ROOT,
  },
}
export const NONE = { records: [], loaded: true, failed: false }

/** A Session with one key, no saved add, and reads that `over` replaces. */
export function sessionOf(over: Record<string, unknown> = {}) {
  const keys = entry<unknown>(ONE_KEY)
  const ready = memoryStore({ status: "ready", value: {} }).readonly
  return {
    keys,
    session: {
      identity: memoryStore({ value: { address: "0x0a" } }).readonly,
      accountKeys: () => keys,
      backupRotations: { view: memoryStore(NONE).readonly },
      backupRotation: null,
      wallet: ready,
      operations: { view: memoryStore(NONE).readonly },
      withdrawals: { list: memoryStore({ ...NONE, hydrated: true }).readonly },
      milestones: { passed: () => memoryStore(false).readonly },
      sponsoredAllowance: {
        snapshot: memoryStore({ status: "loading" }).readonly,
        refresh: vi.fn(),
      },
      railPending: memoryStore({ status: "pending", refreshing: false }).readonly,
      balances: { view: memoryStore({}).readonly },
      backupAddRelease: () => entry({ status: "pending", refreshing: false }),
      paylinkSweep: { rescanned: memoryStore(true).readonly, recheck: vi.fn() },
      backupChainReads: () => entry({ status: "pending", refreshing: false }),
      page: {
        wallClock: memoryStore(1_000).readonly,
        now: () => 1_000,
        platform: { passkey: { base64Url: () => "" } },
      },
      ...over,
    } as never,
  }
}
