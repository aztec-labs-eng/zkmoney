import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { PortalCapacityUnsupportedError, type PortalCapacitySnapshot } from "@obsidion/sdk"
import {
  createPortalCapacityRegistry,
  createPortalCapacityStore,
  portalCapacityKey,
  portalCapacityKeyId,
  type PortalCapacityKey,
  type PortalCapacityStoreOptions,
  type VisibilitySource,
} from "../../src/oxide/portalCapacityStore"

const T0 = Date.UTC(2026, 8, 25, 12)
const KEY: PortalCapacityKey = {
  chainId: 1,
  portal: "0x" + "aa".repeat(20),
  token: "0x" + "bb".repeat(20),
  deployment: "v6@2026-09-01T00:00:00.000Z",
}
const OTHER: PortalCapacityKey = {
  ...KEY,
  portal: "0x" + "cc".repeat(20),
  deployment: "v7@2026-09-20T00:00:00.000Z",
}

const snapshot = (over: Partial<PortalCapacitySnapshot> = {}): PortalCapacitySnapshot => ({
  chainId: KEY.chainId,
  portal: KEY.portal as `0x${string}`,
  token: KEY.token as `0x${string}`,
  decimals: 18,
  blockNumber: 100n,
  blockTimestamp: BigInt(Math.floor(Date.now() / 1000)),
  rateAtomicPerSecond: 7n,
  globalLimitAtomic: 1_000n,
  availableAtomic: 500n,
  ...over,
})

interface Pending {
  key: PortalCapacityKey
  resolve: (s: PortalCapacitySnapshot) => void
  reject: (e: unknown) => void
}

function harness(over: Partial<PortalCapacityStoreOptions> = {}) {
  const pending: Pending[] = []
  const read = vi.fn(
    (key: PortalCapacityKey) =>
      new Promise<PortalCapacitySnapshot>((resolve, reject) =>
        pending.push({ key, resolve, reject }),
      ),
  )
  const resumeListeners = new Set<() => void>()
  let visible = true
  const visibility: VisibilitySource = {
    isVisible: () => visible,
    onResume: (listener) => {
      resumeListeners.add(listener)
      return () => resumeListeners.delete(listener)
    },
  }
  return {
    read,
    pending,
    options: { read, visibility, ...over } as PortalCapacityStoreOptions,
    setVisible(value: boolean) {
      visible = value
      if (value) for (const listener of resumeListeners) listener()
    },
    resumeListeners,
    /** Resolve the oldest open read and let the store apply it. */
    async answer(value: PortalCapacitySnapshot | Error = snapshot()) {
      const next = pending.shift()!
      if (value instanceof Error) next.reject(value)
      else next.resolve(value)
      await vi.advanceTimersByTimeAsync(0)
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
})
afterEach(() => {
  vi.useRealTimers()
})

describe("portalCapacityKey", () => {
  it("names the chain, portal, token and deployment entry", () => {
    const key = portalCapacityKey({
      chainId: "11155111",
      portal: "0xAbC0000000000000000000000000000000000001",
      token: "0xDeF0000000000000000000000000000000000002",
      version: "v6",
      deployedAt: "2026-09-01T00:00:00.000Z",
    } as OxideEnvTuple)
    expect(key).toEqual({
      chainId: 11155111,
      portal: "0xAbC0000000000000000000000000000000000001",
      token: "0xDeF0000000000000000000000000000000000002",
      deployment: "v6@2026-09-01T00:00:00.000Z",
    })
    expect(portalCapacityKeyId(key)).toBe(
      portalCapacityKeyId({
        ...key,
        portal: key.portal.toLowerCase(),
        token: key.token.toLowerCase(),
      }),
    )
    expect(portalCapacityKeyId(key)).not.toBe(portalCapacityKeyId({ ...key, deployment: "v7@x" }))
  })
})

describe("createPortalCapacityStore", () => {
  it("starts loading and reads only once something subscribes", async () => {
    const h = harness()
    const store = createPortalCapacityStore(KEY, h.options)
    expect(store.getState()).toEqual({ status: "loading", key: KEY })
    expect(h.read).not.toHaveBeenCalled()

    store.subscribe(() => {})
    expect(h.read).toHaveBeenCalledTimes(1)
    await h.answer()
    expect(store.getState()).toMatchObject({
      status: "fresh",
      fetchedAt: T0,
      snapshot: { availableAtomic: 500n },
    })
  })

  it("keeps a read of zero capacity as a fresh value", async () => {
    const h = harness()
    const store = createPortalCapacityStore(KEY, h.options)
    store.subscribe(() => {})
    await h.answer(snapshot({ availableAtomic: 0n }))
    expect(store.getState()).toMatchObject({ status: "fresh", snapshot: { availableAtomic: 0n } })
  })

  it("polls every refresh interval while visible, pauses while hidden and reads on resume", async () => {
    const h = harness()
    const store = createPortalCapacityStore(KEY, h.options)
    const unsubscribe = store.subscribe(() => {})
    await h.answer()

    await vi.advanceTimersByTimeAsync(15_000)
    expect(h.read).toHaveBeenCalledTimes(2)
    await h.answer()

    h.setVisible(false)
    await vi.advanceTimersByTimeAsync(45_000)
    expect(h.read).toHaveBeenCalledTimes(2)

    h.setVisible(true)
    expect(h.read).toHaveBeenCalledTimes(3)
    await h.answer()

    unsubscribe()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.read).toHaveBeenCalledTimes(3)
    expect(h.resumeListeners.size).toBe(0)
  })

  it("marks a snapshot stale at the stale age, with or without subscribers", async () => {
    const h = harness()
    const store = createPortalCapacityStore(KEY, h.options)
    const listener = vi.fn()
    store.subscribe(listener)()
    await h.answer()
    expect(store.getState().status).toBe("fresh")

    await vi.advanceTimersByTimeAsync(29_999)
    expect(store.getState().status).toBe("fresh")
    await vi.advanceTimersByTimeAsync(1)
    expect(store.getState()).toMatchObject({ status: "stale", reason: "age", fetchedAt: T0 })
  })

  it("treats a snapshot from an old RPC head as stale, not current", async () => {
    const h = harness()
    const store = createPortalCapacityStore(KEY, h.options)
    store.subscribe(() => {})
    const blockTimestamp = BigInt(Math.floor((T0 - 60_001) / 1000))
    await h.answer(snapshot({ blockTimestamp }))
    expect(store.getState()).toMatchObject({ status: "stale", reason: "head" })

    const relaxed = harness({ policy: { maxHeadAgeMs: Infinity } })
    const local = createPortalCapacityStore(KEY, relaxed.options)
    local.subscribe(() => {})
    await relaxed.answer(snapshot({ blockTimestamp }))
    expect(local.getState().status).toBe("fresh")
  })

  it("does not let an answer from a lagging replica replace a newer block", async () => {
    const h = harness()
    const store = createPortalCapacityStore(KEY, h.options)
    store.subscribe(() => {})
    await h.answer(snapshot({ blockNumber: 200n, availableAtomic: 10n }))

    void store.refresh()
    await h.answer(snapshot({ blockNumber: 199n, availableAtomic: 900n }))
    expect(store.getState()).toMatchObject({
      status: "stale",
      reason: "head",
      snapshot: { blockNumber: 200n, availableAtomic: 10n },
    })
  })

  it("keeps the last snapshot on a failed read, marked unavailable", async () => {
    const h = harness()
    const store = createPortalCapacityStore(KEY, h.options)
    store.subscribe(() => {})
    await h.answer()

    await vi.advanceTimersByTimeAsync(15_000)
    const failure = new Error("rpc down")
    await h.answer(failure)
    expect(store.getState()).toMatchObject({
      status: "unavailable",
      error: failure,
      failedAt: T0 + 15_000,
      lastFetchedAt: T0,
      lastSnapshot: { availableAtomic: 500n },
    })
  })

  it("reports a failed first read as unavailable without any value", async () => {
    const h = harness()
    const store = createPortalCapacityStore(KEY, h.options)
    store.subscribe(() => {})
    await h.answer(new Error("rpc down"))
    const state = store.getState()
    expect(state.status).toBe("unavailable")
    expect(state).not.toHaveProperty("snapshot")
    expect(state).toMatchObject({ lastSnapshot: undefined })
  })

  it("reports identity mismatches and unsupported portals as unsupported", async () => {
    const h = harness()
    const store = createPortalCapacityStore(KEY, h.options)
    store.subscribe(() => {})
    await h.answer(snapshot({ chainId: 5 }))
    expect(store.getState()).toMatchObject({ status: "unsupported", reason: "chain-mismatch" })

    void store.refresh()
    await h.answer(snapshot({ token: ("0x" + "dd".repeat(20)) as `0x${string}` }))
    expect(store.getState()).toMatchObject({ status: "unsupported", reason: "token-mismatch" })

    void store.refresh()
    await h.answer(new PortalCapacityUnsupportedError("no-capacity-getters", "no data"))
    expect(store.getState()).toMatchObject({ status: "unsupported", reason: "no-capacity-getters" })
  })

  it("joins a running read on refresh", async () => {
    const h = harness()
    const store = createPortalCapacityStore(KEY, h.options)
    const first = store.refresh()
    const second = store.refresh()
    expect(h.read).toHaveBeenCalledTimes(1)
    await h.answer()
    expect(await first).toBe(await second)
  })

  describe("refreshForSubmit", () => {
    it("starts a new read instead of joining one already running", async () => {
      const h = harness()
      const store = createPortalCapacityStore(KEY, h.options)
      store.subscribe(() => {})
      expect(h.read).toHaveBeenCalledTimes(1)

      const submit = store.refreshForSubmit()
      expect(h.read).toHaveBeenCalledTimes(2)
      await h.answer(snapshot({ blockNumber: 100n, availableAtomic: 900n }))
      await h.answer(snapshot({ blockNumber: 101n, availableAtomic: 20n }))
      expect(await submit).toMatchObject({ status: "fresh", snapshot: { availableAtomic: 20n } })
    })

    it("resolves to unavailable when the reader throws synchronously", async () => {
      const failure = new Error("no client")
      const store = createPortalCapacityStore(KEY, {
        read: () => {
          throw failure
        },
        visibility: { isVisible: () => true, onResume: () => () => {} },
      })
      await expect(store.refreshForSubmit()).resolves.toMatchObject({
        status: "unavailable",
        error: failure,
      })
    })

    it("never returns a cached fresh result", async () => {
      const h = harness()
      const store = createPortalCapacityStore(KEY, h.options)
      store.subscribe(() => {})
      await h.answer()
      expect(store.getState().status).toBe("fresh")

      const submit = store.refreshForSubmit()
      expect(h.read).toHaveBeenCalledTimes(2)
      await h.answer(new Error("rpc down"))
      expect(await submit).toMatchObject({ status: "unavailable" })
    })

    it("ignores an older read that settles after it", async () => {
      const h = harness()
      const store = createPortalCapacityStore(KEY, h.options)
      store.subscribe(() => {})
      const submit = store.refreshForSubmit()
      const [older, newer] = h.pending.splice(0, 2)
      newer.resolve(snapshot({ blockNumber: 150n, availableAtomic: 1n }))
      await vi.advanceTimersByTimeAsync(0)
      older.reject(new Error("late failure"))
      await vi.advanceTimersByTimeAsync(0)
      expect(await submit).toMatchObject({ status: "fresh", snapshot: { availableAtomic: 1n } })
      expect(store.getState().status).toBe("fresh")
    })
  })
})

describe("createPortalCapacityRegistry", () => {
  it("shares one store and one request per key", async () => {
    const h = harness()
    const registry = createPortalCapacityRegistry(h.options)
    const a = registry.store(KEY)
    const b = registry.store({ ...KEY, portal: KEY.portal.toUpperCase().replace("0X", "0x") })
    expect(a).toBe(b)
    a.subscribe(() => {})
    b.subscribe(() => {})
    expect(h.read).toHaveBeenCalledTimes(1)
  })

  it("gives another deployment its own empty store, untouched by the old key's late answer", async () => {
    const h = harness()
    const registry = createPortalCapacityRegistry(h.options)
    const before = registry.store(KEY)
    before.subscribe(() => {})

    const after = registry.store(OTHER)
    expect(after.getState()).toEqual({ status: "loading", key: OTHER })
    after.subscribe(() => {})

    await h.answer(snapshot({ availableAtomic: 999n }))
    expect(after.getState().status).toBe("loading")
    expect(h.pending[0].key).toEqual(OTHER)
    await h.answer(snapshot({ portal: OTHER.portal as `0x${string}`, availableAtomic: 3n }))
    expect(after.getState()).toMatchObject({ status: "fresh", snapshot: { availableAtomic: 3n } })
    expect(before.getState()).toMatchObject({
      status: "fresh",
      snapshot: { availableAtomic: 999n },
    })
  })
})
