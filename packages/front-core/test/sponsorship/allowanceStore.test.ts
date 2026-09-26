/**
 * The signed-in account's allowance. It belongs to one account on one deployment: switching either
 * clears it before a new read lands, and a late answer for the old one is dropped. An exhausted
 * allowance is read again once its renewal wait passes, and only that read can report the renewal.
 */
import { describe, expect, it, vi } from "vitest"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import {
  ALLOWANCE_RENEWAL_MAX_WAIT_MS,
  ALLOWANCE_RENEWAL_RECHECK_MS,
  SponsoredAllowanceStore,
  type AllowanceRead,
  type AllowanceStoreClock,
} from "../../src/core/sponsorship"

function fakeClock() {
  let now = 0
  const timers: { at: number; fn: () => void; id: number }[] = []
  let nextId = 1
  const clock: AllowanceStoreClock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = nextId++
      timers.push({ at: now + ms, fn, id })
      return id
    },
    clearTimeout: (id) => {
      const i = timers.findIndex((timer) => timer.id === id)
      if (i >= 0) timers.splice(i, 1)
    },
  }
  const advance = (ms: number) => {
    now += ms
    for (const timer of timers.filter((t) => t.at <= now)) {
      timers.splice(timers.indexOf(timer), 1)
      timer.fn()
    }
  }
  return { clock, advance, pending: () => timers.length }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const read = (
  allowance: Partial<ClaimFpcAllowance> & { source: "summary" | "legacy" },
): AllowanceRead => ({
  fpcAddress: "0xf9c",
  railId: 1,
  allowance: {
    subscribed: true,
    uses: 0,
    maxTx: 100,
    refillPeriod: 86_400,
    nextUses: 0,
    spendable: false,
    available: 0,
    anchor: { blockNumber: 1, timestamp: 10_000 },
    ...allowance,
  } as ClaimFpcAllowance,
})

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("SponsoredAllowanceStore", () => {
  it("starts signed out and loads when an account scope arrives", async () => {
    const store = new SponsoredAllowanceStore(fakeClock().clock)
    expect(store.getSnapshot()).toEqual({ status: "signed-out" })
    store.setScope({ key: "alice|v1", read: async () => read({ source: "legacy", uses: 5 }) })
    expect(store.getSnapshot()).toEqual({ status: "loading", scope: "alice|v1" })
    await flush()
    expect(store.getSnapshot()).toMatchObject({
      status: "ready",
      scope: "alice|v1",
      state: { kind: "available", available: 5 },
    })
  })

  it("clears on an account change and drops the old account's late answer", async () => {
    const store = new SponsoredAllowanceStore(fakeClock().clock)
    const alice = deferred<AllowanceRead>()
    store.setScope({ key: "alice|v1", read: () => alice.promise })
    store.setScope({
      key: "bob|v1",
      read: async () => read({ source: "legacy", subscribed: false }),
    })
    expect(store.getSnapshot()).toEqual({ status: "loading", scope: "bob|v1" })
    await flush()
    alice.resolve(read({ source: "legacy", uses: 9 }))
    await flush()
    expect(store.getSnapshot()).toMatchObject({
      scope: "bob|v1",
      state: { kind: "not-subscribed" },
    })
  })

  it("clears on a deployment change", async () => {
    const store = new SponsoredAllowanceStore(fakeClock().clock)
    store.setScope({ key: "alice|v1", read: async () => read({ source: "legacy", uses: 9 }) })
    await flush()
    store.setScope({ key: "alice|v2", read: () => new Promise(() => {}) })
    expect(store.getSnapshot()).toEqual({ status: "loading", scope: "alice|v2" })
  })

  it("forgets the account on sign-out", async () => {
    const store = new SponsoredAllowanceStore(fakeClock().clock)
    store.setScope({ key: "alice|v1", read: async () => read({ source: "legacy", uses: 9 }) })
    await flush()
    store.setScope(undefined)
    expect(store.getSnapshot()).toEqual({ status: "signed-out" })
  })

  it("does not notify when a signed-out store is told it is signed out", () => {
    const store = new SponsoredAllowanceStore(fakeClock().clock)
    const listener = vi.fn()
    store.subscribe(listener)
    store.setScope(undefined)
    expect(listener).not.toHaveBeenCalled()
  })

  it("keeps the read when the same scope re-renders with a new reader", async () => {
    const store = new SponsoredAllowanceStore(fakeClock().clock)
    const first = vi.fn(async () => read({ source: "legacy", uses: 9 }))
    store.setScope({ key: "alice|v1", read: first })
    await flush()
    const second = vi.fn(async () => read({ source: "legacy", uses: 8 }))
    store.setScope({ key: "alice|v1", read: second })
    expect(store.getSnapshot()).toMatchObject({ status: "ready", state: { available: 9 } })
    expect(second).not.toHaveBeenCalled()
    await store.refresh()
    expect(store.getSnapshot()).toMatchObject({ status: "ready", state: { available: 8 } })
  })

  it("reports a failed read as unavailable rather than as zero", async () => {
    const store = new SponsoredAllowanceStore(fakeClock().clock)
    store.setScope({
      key: "alice|v1",
      read: async () => {
        throw new Error("PXE is busy")
      },
    })
    await flush()
    expect(store.getSnapshot()).toMatchObject({ status: "unavailable", scope: "alice|v1" })
  })

  it("shares one read between concurrent refreshes", async () => {
    const store = new SponsoredAllowanceStore(fakeClock().clock)
    const reader = vi.fn(async () => read({ source: "legacy", uses: 2 }))
    store.setScope({ key: "alice|v1", read: reader })
    await Promise.all([store.refresh(), store.refresh()])
    expect(reader).toHaveBeenCalledTimes(1)
  })

  it("reads an exhausted allowance again when its wait passes, and trusts only that read", async () => {
    const { clock, advance } = fakeClock()
    const store = new SponsoredAllowanceStore(clock)
    const answers = [
      // Exhausted, renewing 3,600 chain seconds after this anchor.
      read({ source: "summary", renewsAt: 13_600, anchor: { blockNumber: 1, timestamp: 10_000 } }),
      // The PXE's anchor still trails the renewal: the contract says not yet.
      read({ source: "summary", renewsAt: 13_600, anchor: { blockNumber: 2, timestamp: 13_590 } }),
      read({
        source: "summary",
        renewsAt: 13_600,
        spendable: true,
        available: 100,
        anchor: { blockNumber: 3, timestamp: 13_620 },
      }),
    ]
    const reader = vi.fn(async () => answers.shift()!)
    store.setScope({ key: "alice|v1", read: reader })
    await flush()
    expect(store.getSnapshot()).toMatchObject({ state: { kind: "exhausted" } })

    advance(3_600_000 - 1)
    await flush()
    expect(reader).toHaveBeenCalledTimes(1)
    advance(1)
    await flush()
    expect(reader).toHaveBeenCalledTimes(2)
    expect(store.getSnapshot()).toMatchObject({ state: { kind: "exhausted" } })

    advance(ALLOWANCE_RENEWAL_RECHECK_MS)
    await flush()
    expect(reader).toHaveBeenCalledTimes(3)
    expect(store.getSnapshot()).toMatchObject({
      state: { kind: "renews-on-next-action", available: 100 },
    })
  })

  it("cancels the renewal read when the scope changes", async () => {
    const { clock, pending } = fakeClock()
    const store = new SponsoredAllowanceStore(clock)
    store.setScope({
      key: "alice|v1",
      read: async () => read({ source: "summary", renewsAt: 13_600 }),
    })
    await flush()
    expect(pending()).toBe(1)
    store.setScope(undefined)
    expect(pending()).toBe(0)
  })

  it("reads a long renewal again at the longest wait instead of overflowing the timer", async () => {
    const { clock, advance } = fakeClock()
    const store = new SponsoredAllowanceStore(clock)
    // A 30-day wait: longer than a browser timer can hold.
    const reader = vi.fn(async () =>
      read({ source: "summary", renewsAt: 10_000 + 30 * 86_400, refillPeriod: 30 * 86_400 }),
    )
    store.setScope({ key: "alice|v1", read: reader })
    await flush()
    advance(ALLOWANCE_RENEWAL_MAX_WAIT_MS - 1)
    await flush()
    expect(reader).toHaveBeenCalledTimes(1)
    advance(1)
    await flush()
    expect(reader).toHaveBeenCalledTimes(2)
  })

  it("forgets the account and stops its renewal read when the last subscriber leaves", async () => {
    const { clock, pending } = fakeClock()
    const store = new SponsoredAllowanceStore(clock)
    const first = store.subscribe(() => {})
    const second = store.subscribe(() => {})
    store.setScope({
      key: "alice|v1",
      read: async () => read({ source: "summary", renewsAt: 13_600 }),
    })
    await flush()
    expect(pending()).toBe(1)
    first()
    expect(store.getSnapshot()).toMatchObject({ status: "ready", scope: "alice|v1" })
    second()
    expect(store.getSnapshot()).toEqual({ status: "signed-out" })
    expect(pending()).toBe(0)
  })

  it("drops an obsolete read after the scope goes A → B → A, whether it lands before or after the new one", async () => {
    const store = new SponsoredAllowanceStore(fakeClock().clock)
    const oldA = deferred<AllowanceRead>()
    const newA = deferred<AllowanceRead>()
    store.setScope({ key: "alice|v1", read: () => oldA.promise })
    store.setScope({ key: "bob|v1", read: () => new Promise(() => {}) })
    store.setScope({ key: "alice|v1", read: () => newA.promise })

    oldA.resolve(read({ source: "legacy", uses: 9 }))
    await flush()
    expect(store.getSnapshot()).toEqual({ status: "loading", scope: "alice|v1" })

    newA.resolve(read({ source: "legacy", uses: 2 }))
    await flush()
    expect(store.getSnapshot()).toMatchObject({ status: "ready", state: { available: 2 } })
  })

  it("drops an obsolete read that lands after the new activation's read", async () => {
    const store = new SponsoredAllowanceStore(fakeClock().clock)
    const oldA = deferred<AllowanceRead>()
    store.setScope({ key: "alice|v1", read: () => oldA.promise })
    store.setScope({ key: "bob|v1", read: () => new Promise(() => {}) })
    store.setScope({ key: "alice|v1", read: async () => read({ source: "legacy", uses: 2 }) })
    await flush()
    oldA.resolve(read({ source: "summary", renewsAt: 13_600 }))
    await flush()
    expect(store.getSnapshot()).toMatchObject({ status: "ready", state: { kind: "available" } })
  })

  it("drops an obsolete failure after the scope goes A → B → A", async () => {
    const store = new SponsoredAllowanceStore(fakeClock().clock)
    const oldA = deferred<AllowanceRead>()
    store.setScope({ key: "alice|v1", read: () => oldA.promise })
    store.setScope({ key: "bob|v1", read: () => new Promise(() => {}) })
    store.setScope({ key: "alice|v1", read: async () => read({ source: "legacy", uses: 2 }) })
    await flush()
    oldA.reject(new Error("PXE is busy"))
    await flush()
    expect(store.getSnapshot()).toMatchObject({ status: "ready", state: { available: 2 } })
  })

  it("drops a read from before the last subscriber left when the same account comes back", async () => {
    const store = new SponsoredAllowanceStore(fakeClock().clock)
    const before = deferred<AllowanceRead>()
    const after = deferred<AllowanceRead>()
    const leave = store.subscribe(() => {})
    store.setScope({ key: "alice|v1", read: () => before.promise })
    leave()
    store.subscribe(() => {})
    store.setScope({ key: "alice|v1", read: () => after.promise })

    before.resolve(read({ source: "summary", renewsAt: 13_600 }))
    await flush()
    expect(store.getSnapshot()).toEqual({ status: "loading", scope: "alice|v1" })
    after.resolve(read({ source: "legacy", uses: 4 }))
    await flush()
    expect(store.getSnapshot()).toMatchObject({ status: "ready", state: { available: 4 } })
  })

  it("keeps a pending read when the same scope only swaps its reader", async () => {
    const store = new SponsoredAllowanceStore(fakeClock().clock)
    const pending = deferred<AllowanceRead>()
    store.setScope({ key: "alice|v1", read: () => pending.promise })
    store.setScope({ key: "alice|v1", read: async () => read({ source: "legacy", uses: 1 }) })
    pending.resolve(read({ source: "legacy", uses: 6 }))
    await flush()
    expect(store.getSnapshot()).toMatchObject({ status: "ready", state: { available: 6 } })
  })

  it("does not let an earlier activation's renewal timer read into a later one", async () => {
    const { clock, advance } = fakeClock()
    const store = new SponsoredAllowanceStore(clock)
    store.setScope({
      key: "alice|v1",
      read: async () => read({ source: "summary", renewsAt: 13_600 }),
    })
    await flush()
    const later = vi.fn(() => new Promise<AllowanceRead>(() => {}))
    store.setScope({ key: "bob|v1", read: later })
    store.setScope({ key: "alice|v1", read: later })
    expect(later).toHaveBeenCalledTimes(2)
    advance(ALLOWANCE_RENEWAL_MAX_WAIT_MS)
    await flush()
    expect(later).toHaveBeenCalledTimes(2)
  })
})
