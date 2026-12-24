/**
 * One session's allowance: each reader that opens reads it again over the last amount, and readers
 * open together share one read.
 */
import { describe, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import { queries } from "../../src/engine/runtime/query"
import { memoryStore } from "../../src/engine/store/store"
import {
  sponsoredAllowance,
  type AllowanceRead,
  type AllowanceUsage,
  type SponsoredAllowance,
} from "../../src/core/sponsorship"

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const read = (allowance: Partial<ClaimFpcAllowance>): AllowanceRead => ({
  fpcAddress: "0xf9c",
  railId: 1,
  payer: "0xalice",
  allowance: {
    subscribed: true,
    spendable: 0n,
    allowance: 100n,
    refillPeriod: 86_400,
    ...allowance,
  },
})

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const query = () =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })
const noUsage = async (): Promise<AllowanceUsage | undefined> => undefined
const listen = (allowance: SponsoredAllowance) => allowance.snapshot.subscribe(() => {})

describe("sponsoredAllowance", () => {
  it("reads nothing until a reader comes, then reads once for each reader that opens", async () => {
    const fetch = vi.fn(async () => read({ spendable: 5n }))
    const allowance = sponsoredAllowance(query(), fetch, noUsage)
    expect(fetch).not.toHaveBeenCalled()
    const off = listen(allowance)
    await flush()
    expect(allowance.snapshot.get()).toMatchObject({ status: "ready", state: { available: 5n } })
    expect(fetch).toHaveBeenCalledTimes(1)
    off()
    listen(allowance)
    await flush()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("reports a failed read as unavailable rather than as zero", async () => {
    const allowance = sponsoredAllowance(
      query(),
      async () => {
        throw new Error("PXE down")
      },
      noUsage,
    )
    listen(allowance)
    await flush()
    expect(allowance.snapshot.get()).toMatchObject({ status: "unavailable" })
  })

  it("shares one read between concurrent refreshes", async () => {
    const fetch = vi.fn(async () => read({ spendable: 1n }))
    const allowance = sponsoredAllowance(query(), fetch, noUsage)
    allowance.refresh()
    allowance.refresh()
    listen(allowance)
    await flush()
    expect(allowance.snapshot.get()).toMatchObject({ status: "ready", state: { available: 1n } })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it("shows the last amount, marked refreshing, while a new read runs", async () => {
    const next = deferred<AllowanceRead>()
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(read({ spendable: 5n }))
      .mockReturnValueOnce(next.promise)
    const allowance = sponsoredAllowance(query(), fetch, noUsage)
    const off = listen(allowance)
    await flush()
    off()
    listen(allowance)
    expect(allowance.snapshot.get()).toMatchObject({
      status: "ready",
      state: { available: 5n },
      refreshing: true,
    })
    next.resolve(read({ spendable: 6n }))
    await flush()
    expect(allowance.snapshot.get()).toMatchObject({ state: { available: 6n }, refreshing: false })
  })

  it("keeps the last amount after a failed re-read, marked with the failure", async () => {
    const error = new Error("PXE down")
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(read({ spendable: 0n, refillPeriod: 0 }))
      .mockRejectedValueOnce(error)
    const allowance = sponsoredAllowance(query(), fetch, noUsage)
    listen(allowance)
    await flush()
    allowance.refresh()
    await flush()
    expect(allowance.snapshot.get()).toMatchObject({
      status: "ready",
      state: { kind: "does-not-renew" },
      refreshing: false,
      error,
    })
  })

  it("reads again on a refresh after a failed read", async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("PXE down"))
      .mockResolvedValueOnce(read({ spendable: 6n }))
    const allowance = sponsoredAllowance(query(), fetch, noUsage)
    listen(allowance)
    await flush()
    expect(allowance.snapshot.get()).toMatchObject({ status: "unavailable" })
    allowance.refresh()
    await flush()
    expect(allowance.snapshot.get()).toMatchObject({ status: "ready", state: { available: 6n } })
  })

  describe("usage split", () => {
    const usageOf = (allowance: SponsoredAllowance) => {
      const snapshot = allowance.snapshot.get()
      return snapshot.status === "ready" ? snapshot.read.usage : "not ready"
    }

    it("shows the amount before the split lands, then adds it", async () => {
      const split = deferred<AllowanceUsage | undefined>()
      const allowance = sponsoredAllowance(
        query(),
        async () => read({ spendable: 5n }),
        () => split.promise,
      )
      listen(allowance)
      await flush()
      expect(allowance.snapshot.get()).toMatchObject({ status: "ready", state: { available: 5n } })
      expect(usageOf(allowance)).toBeUndefined()
      split.resolve({ yours: 3n, depositAddresses: 2n })
      await flush()
      expect(usageOf(allowance)).toEqual({ yours: 3n, depositAddresses: 2n })
    })

    it("drops a split for a replaced read, and adds the new read's own", async () => {
      const splits = [
        deferred<AllowanceUsage | undefined>(),
        deferred<AllowanceUsage | undefined>(),
      ]
      let call = 0
      const allowance = sponsoredAllowance(
        query(),
        async () => read({ spendable: 5n - BigInt(call) }),
        () => splits[call++]!.promise,
      )
      listen(allowance)
      await flush()
      allowance.refresh()
      await flush()
      expect(allowance.snapshot.get()).toMatchObject({ state: { available: 4n } })
      splits[0]!.resolve({ yours: 3n, depositAddresses: 2n })
      await flush()
      expect(usageOf(allowance)).toBeUndefined()
      splits[1]!.resolve({ yours: 3n, depositAddresses: 3n })
      await flush()
      expect(usageOf(allowance)).toEqual({ yours: 3n, depositAddresses: 3n })
    })

    /** A reader opens, leaves while its split is out, and the next reader opens on a held amount. */
    function reopened() {
      const splits = [
        deferred<AllowanceUsage | undefined>(),
        deferred<AllowanceUsage | undefined>(),
      ]
      const second = deferred<AllowanceRead>()
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(read({ spendable: 5n }))
        .mockReturnValueOnce(second.promise)
      let call = 0
      const allowance = sponsoredAllowance(query(), fetch, () => splits[call++]!.promise)
      return { splits, second, allowance, splitCalls: () => call }
    }

    it("splits a reopened reader's amount when it lands before the split in flight", async () => {
      const { splits, second, allowance } = reopened()
      const off = listen(allowance)
      await flush()
      off()
      listen(allowance)
      second.resolve(read({ spendable: 4n }))
      await flush()
      splits[0]!.resolve({ yours: 3n, depositAddresses: 2n })
      await flush()
      splits[1]!.resolve({ yours: 4n, depositAddresses: 2n })
      await flush()
      expect(allowance.snapshot.get()).toMatchObject({ state: { available: 4n } })
      expect(usageOf(allowance)).toEqual({ yours: 4n, depositAddresses: 2n })
    })

    it("shows a reopened reader's amount without a split when it lands after the split in flight", async () => {
      const { splits, second, allowance, splitCalls } = reopened()
      const off = listen(allowance)
      await flush()
      off()
      listen(allowance)
      await flush()
      splits[0]!.resolve({ yours: 3n, depositAddresses: 2n })
      await flush()
      second.resolve(read({ spendable: 4n }))
      await flush()
      expect(allowance.snapshot.get()).toMatchObject({ state: { available: 4n } })
      expect(usageOf(allowance)).toBeUndefined()
      expect(splitCalls()).toBe(1)
    })

    it("splits once when its last reader leaves while the split is out", async () => {
      const first = deferred<AllowanceUsage | undefined>()
      const fetch = vi.fn(async () => read({ spendable: 5n }))
      const split = vi
        .fn<() => Promise<AllowanceUsage | undefined>>()
        .mockReturnValueOnce(first.promise)
        .mockReturnValue(deferred<AllowanceUsage | undefined>().promise)
      const allowance = sponsoredAllowance(query(), fetch, split)
      const off = listen(allowance)
      await flush()
      off()
      first.resolve({ yours: 3n, depositAddresses: 2n })
      await flush()
      expect(usageOf(allowance)).toEqual({ yours: 3n, depositAddresses: 2n })
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(split).toHaveBeenCalledTimes(1)
    })

    it("splits each fresh amount again, the same amount included", async () => {
      const split = vi
        .fn<() => Promise<AllowanceUsage | undefined>>()
        .mockResolvedValueOnce({ yours: 3n, depositAddresses: 2n })
        .mockResolvedValueOnce({ yours: 4n, depositAddresses: 1n })
        .mockResolvedValueOnce({ yours: 5n, depositAddresses: 0n })
      const allowance = sponsoredAllowance(query(), async () => read({ spendable: 5n }), split)
      const off = listen(allowance)
      await flush()
      await flush()
      expect(usageOf(allowance)).toEqual({ yours: 3n, depositAddresses: 2n })
      allowance.refresh()
      await flush()
      await flush()
      expect(split).toHaveBeenCalledTimes(2)
      expect(usageOf(allowance)).toEqual({ yours: 4n, depositAddresses: 1n })
      // A reader that opens later reads the amount and its split again.
      off()
      listen(allowance)
      await flush()
      await flush()
      expect(split).toHaveBeenCalledTimes(3)
      expect(usageOf(allowance)).toEqual({ yours: 5n, depositAddresses: 0n })
    })

    it("reads a failed split again on its backoff, never taking the failure for no split", async () => {
      vi.useFakeTimers()
      try {
        const split = vi
          .fn<() => Promise<AllowanceUsage | undefined>>()
          .mockRejectedValueOnce(new Error("PXE sync failed"))
          .mockResolvedValueOnce({ yours: 3n, depositAddresses: 2n })
        const allowance = sponsoredAllowance(query(), async () => read({ spendable: 5n }), split)
        listen(allowance)
        await vi.advanceTimersByTimeAsync(0)
        expect(usageOf(allowance)).toBeUndefined()
        await vi.advanceTimersByTimeAsync(5_000)
        expect(split).toHaveBeenCalledTimes(2)
        expect(usageOf(allowance)).toEqual({ yours: 3n, depositAddresses: 2n })
      } finally {
        vi.useRealTimers()
      }
    })

    it.each([
      ["spent back down after a refill", 4n],
      ["refilled", 100n],
    ])("shows no split under a new amount, %s, until its own lands", async (_, spendable) => {
      const splits = [
        deferred<AllowanceUsage | undefined>(),
        deferred<AllowanceUsage | undefined>(),
      ]
      const amounts = [read({ spendable: 5n }), read({ spendable })]
      let call = 0
      const allowance = sponsoredAllowance(
        query(),
        async () => amounts[call]!,
        () => splits[call++]!.promise,
      )
      listen(allowance)
      await flush()
      splits[0]!.resolve({ yours: 90n, depositAddresses: 5n })
      await flush()
      expect(usageOf(allowance)).toEqual({ yours: 90n, depositAddresses: 5n })
      allowance.refresh()
      await flush()
      expect(allowance.snapshot.get()).toMatchObject({ state: { available: spendable } })
      expect(usageOf(allowance)).toBeUndefined()
      splits[1]!.resolve({ yours: 1n, depositAddresses: 0n })
      await flush()
      expect(usageOf(allowance)).toEqual({ yours: 1n, depositAddresses: 0n })
    })

    it("keeps the amount when the split fails", async () => {
      const allowance = sponsoredAllowance(
        query(),
        async () => read({ spendable: 5n }),
        async () => {
          throw new Error("PXE sync failed")
        },
      )
      listen(allowance)
      await flush()
      await flush()
      expect(allowance.snapshot.get()).toMatchObject({ status: "ready", state: { available: 5n } })
      expect(usageOf(allowance)).toBeUndefined()
    })
  })
})
