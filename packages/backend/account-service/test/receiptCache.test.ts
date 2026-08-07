import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"

import type { BundlerService, UserOpReceipt } from "../src/services/bundler/bundler_service.js"
import { withReceiptCache } from "../src/services/bundler/receiptCache.js"

const HASH = `0x${"11".repeat(32)}` as Hex
const OTHER_HASH = `0x${"22".repeat(32)}` as Hex
const LANDED: UserOpReceipt = { txHash: `0x${"ab".repeat(32)}` as Hex, success: true }

const TTL = 2_000
const IN_FLIGHT = 10_000

/** A bundler whose receipt lookups are scripted, counting how often upstream is reached. */
function stubBundler(): BundlerService & { calls: () => number; queue: unknown[] } {
  const getReceipt = vi.fn(async () => null as UserOpReceipt | null)
  return {
    getInfo: () => ({}),
    userOpHash: async () => HASH,
    bundle: async () => ({ userOpHash: HASH }),
    getReceipt,
    calls: () => getReceipt.mock.calls.length,
    queue: [],
  } as never
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("withReceiptCache", () => {
  it("answers a repeat poll for a pending op without going upstream again", async () => {
    const inner = stubBundler()
    const cached = withReceiptCache(inner, { absentTtlMs: TTL, inFlightMaxMs: IN_FLIGHT })

    expect(await cached.getReceipt(HASH)).toBeNull()
    expect(await cached.getReceipt(HASH)).toBeNull()
    expect(inner.calls()).toBe(1)
  })

  it("re-checks upstream once the pending answer goes stale", async () => {
    const inner = stubBundler()
    const cached = withReceiptCache(inner, { absentTtlMs: TTL, inFlightMaxMs: IN_FLIGHT })

    await cached.getReceipt(HASH)
    vi.setSystemTime(Date.now() + TTL + 1)
    await cached.getReceipt(HASH)
    expect(inner.calls()).toBe(2)
  })

  it("stops polling upstream entirely once the op has landed", async () => {
    const inner = stubBundler()
    vi.mocked(inner.getReceipt).mockResolvedValue(LANDED)
    const cached = withReceiptCache(inner, { absentTtlMs: TTL, inFlightMaxMs: IN_FLIGHT })

    expect(await cached.getReceipt(HASH)).toEqual(LANDED)
    // A landed receipt is final, so even long past the pending TTL it is served from memory.
    vi.setSystemTime(Date.now() + TTL * 100)
    expect(await cached.getReceipt(HASH)).toEqual(LANDED)
    expect(inner.calls()).toBe(1)
  })

  it("collapses a burst of concurrent pollers into one upstream call", async () => {
    const inner = stubBundler()
    let release!: (r: UserOpReceipt | null) => void
    vi.mocked(inner.getReceipt).mockReturnValue(
      new Promise<UserOpReceipt | null>((resolve) => {
        release = resolve
      }),
    )
    const cached = withReceiptCache(inner, { absentTtlMs: TTL, inFlightMaxMs: IN_FLIGHT })

    const all = Promise.all(Array.from({ length: 25 }, () => cached.getReceipt(HASH)))
    release(null)
    expect(await all).toEqual(Array(25).fill(null))
    expect(inner.calls()).toBe(1)
  })

  it("shares one in-flight lookup across a slow upstream", async () => {
    const inner = stubBundler()
    let release!: (r: UserOpReceipt | null) => void
    vi.mocked(inner.getReceipt).mockReturnValue(
      new Promise<UserOpReceipt | null>((resolve) => {
        release = resolve
      }),
    )
    const cached = withReceiptCache(inner, { absentTtlMs: TTL, inFlightMaxMs: IN_FLIGHT })

    const first = cached.getReceipt(HASH)
    // The absent TTL must not expire an unsettled lookup into a second concurrent call.
    vi.setSystemTime(Date.now() + TTL * 2)
    const second = cached.getReceipt(HASH)
    release(null)
    await Promise.all([first, second])
    expect(inner.calls()).toBe(1)
  })

  it("stops sharing a lookup that never settles, rather than pinning the hash forever", async () => {
    const inner = stubBundler()
    // Nothing upstream guarantees a receipt RPC ever comes back.
    vi.mocked(inner.getReceipt).mockReturnValueOnce(new Promise<UserOpReceipt | null>(() => {}))
    const cached = withReceiptCache(inner, { absentTtlMs: TTL, inFlightMaxMs: IN_FLIGHT })

    void cached.getReceipt(HASH)
    vi.setSystemTime(Date.now() + IN_FLIGHT + 1)
    // A later caller gets a fresh lookup instead of inheriting the wedged one.
    expect(await cached.getReceipt(HASH)).toBeNull()
    expect(inner.calls()).toBe(2)
  })

  it("never evicts a lookup someone is still waiting on", async () => {
    const inner = stubBundler()
    let release!: (r: UserOpReceipt | null) => void
    vi.mocked(inner.getReceipt).mockReturnValueOnce(
      new Promise<UserOpReceipt | null>((resolve) => {
        release = resolve
      }),
    )
    const cached = withReceiptCache(inner, {
      absentTtlMs: TTL,
      inFlightMaxMs: IN_FLIGHT,
      maxEntries: 2,
    })

    const inFlight = cached.getReceipt(HASH)
    // Churn distinct hashes past the bound; the pending entry must survive it.
    await cached.getReceipt(OTHER_HASH)
    await cached.getReceipt(`0x${"33".repeat(32)}` as Hex)
    await cached.getReceipt(`0x${"44".repeat(32)}` as Hex)

    const rejoined = cached.getReceipt(HASH)
    release(null)
    await Promise.all([inFlight, rejoined])
    // Four distinct hashes, and the churn never restarted the one still in flight.
    expect(inner.calls()).toBe(4)
  })

  it("treats a hash as the same op whatever its casing", async () => {
    const inner = stubBundler()
    const cached = withReceiptCache(inner, { absentTtlMs: TTL, inFlightMaxMs: IN_FLIGHT })

    await cached.getReceipt(HASH)
    await cached.getReceipt(HASH.toUpperCase().replace("0X", "0x") as Hex)
    expect(inner.calls()).toBe(1)
    // Upstream is queried under one spelling, so an implementation keying on the exact string
    // (self mode's submitted map) cannot be handed a hash it will fail to match.
    expect(vi.mocked(inner.getReceipt).mock.calls[0][0]).toBe(HASH)
  })

  it("does not cache a failed lookup", async () => {
    const inner = stubBundler()
    vi.mocked(inner.getReceipt).mockRejectedValueOnce(new Error("upstream down"))
    const cached = withReceiptCache(inner, { absentTtlMs: TTL, inFlightMaxMs: IN_FLIGHT })

    await expect(cached.getReceipt(HASH)).rejects.toThrow("upstream down")
    // The next caller retries rather than inheriting the rejection.
    expect(await cached.getReceipt(HASH)).toBeNull()
    expect(inner.calls()).toBe(2)
  })

  it("keys per op, so one hash never answers for another", async () => {
    const inner = stubBundler()
    const cached = withReceiptCache(inner, { absentTtlMs: TTL, inFlightMaxMs: IN_FLIGHT })

    await cached.getReceipt(HASH)
    await cached.getReceipt(OTHER_HASH)
    expect(inner.calls()).toBe(2)
  })

  it("bounds the map, evicting the oldest entry", async () => {
    const inner = stubBundler()
    const cached = withReceiptCache(inner, {
      absentTtlMs: TTL,
      inFlightMaxMs: IN_FLIGHT,
      maxEntries: 2,
    })

    await cached.getReceipt(HASH)
    await cached.getReceipt(OTHER_HASH)
    await cached.getReceipt(`0x${"33".repeat(32)}` as Hex)
    // HASH was evicted by the third insert, so polling it again reaches upstream.
    await cached.getReceipt(HASH)
    expect(inner.calls()).toBe(4)
  })

  it("delegates bundling and hashing untouched", async () => {
    const inner = stubBundler()
    const cached = withReceiptCache(inner, { absentTtlMs: TTL, inFlightMaxMs: IN_FLIGHT })

    expect(await cached.bundle({} as never)).toEqual({ userOpHash: HASH })
    expect(await cached.userOpHash({} as never)).toBe(HASH)
  })
})
