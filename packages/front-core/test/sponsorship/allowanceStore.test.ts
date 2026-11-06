/**
 * One session's allowance: each new reader reads it again over the last count, and concurrent
 * reads share one.
 */
import { describe, expect, it, vi } from "vitest"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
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
  allowance: { subscribed: true, uses: 0, maxTx: 100, refillPeriod: 86_400, ...allowance },
})

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const listen = (allowance: SponsoredAllowance) => allowance.snapshot.subscribe(() => {})

describe("sponsoredAllowance", () => {
  it("reads nothing until a reader comes, then reads for each new one", async () => {
    const fetch = vi.fn(async () => read({ uses: 5 }))
    const allowance = sponsoredAllowance(fetch)
    expect(fetch).not.toHaveBeenCalled()
    listen(allowance)
    await flush()
    expect(allowance.snapshot.get()).toMatchObject({ status: "ready", state: { available: 5 } })
    listen(allowance)
    await flush()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("reports a failed read as unavailable rather than as zero", async () => {
    const allowance = sponsoredAllowance(async () => {
      throw new Error("PXE down")
    })
    listen(allowance)
    await flush()
    expect(allowance.snapshot.get()).toMatchObject({ status: "unavailable" })
  })

  it("shares one read between concurrent refreshes", async () => {
    const fetch = vi.fn(async () => read({ uses: 1 }))
    const allowance = sponsoredAllowance(fetch)
    allowance.refresh()
    allowance.refresh()
    listen(allowance)
    await flush()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it("shows the last count, marked refreshing, while a new read runs", async () => {
    const next = deferred<AllowanceRead>()
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(read({ uses: 5 }))
      .mockReturnValueOnce(next.promise)
    const allowance = sponsoredAllowance(fetch)
    listen(allowance)
    await flush()
    listen(allowance)
    expect(allowance.snapshot.get()).toMatchObject({
      status: "ready",
      state: { available: 5 },
      refreshing: true,
    })
    next.resolve(read({ uses: 6 }))
    await flush()
    expect(allowance.snapshot.get()).toMatchObject({ state: { available: 6 }, refreshing: false })
  })

  it("reads again on a refresh after a failed read", async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("PXE down"))
      .mockResolvedValueOnce(read({ uses: 6 }))
    const allowance = sponsoredAllowance(fetch)
    listen(allowance)
    await flush()
    expect(allowance.snapshot.get()).toMatchObject({ status: "unavailable" })
    allowance.refresh()
    await flush()
    expect(allowance.snapshot.get()).toMatchObject({ status: "ready", state: { available: 6 } })
  })

  describe("usage split", () => {
    const usageOf = (allowance: SponsoredAllowance) => {
      const snapshot = allowance.snapshot.get()
      return snapshot.status === "ready" ? snapshot.read.usage : "not ready"
    }

    it("shows the count before the split lands, then adds it", async () => {
      const split = deferred<AllowanceUsage | undefined>()
      const allowance = sponsoredAllowance(
        async () => read({ uses: 5 }),
        () => split.promise,
      )
      listen(allowance)
      await flush()
      expect(allowance.snapshot.get()).toMatchObject({ status: "ready", state: { available: 5 } })
      expect(usageOf(allowance)).toBeUndefined()
      split.resolve({ yours: 3, depositAddresses: 2 })
      await flush()
      expect(usageOf(allowance)).toEqual({ yours: 3, depositAddresses: 2 })
    })

    it("drops a split for a replaced read, and adds the new read's own", async () => {
      const splits = [
        deferred<AllowanceUsage | undefined>(),
        deferred<AllowanceUsage | undefined>(),
      ]
      let call = 0
      const allowance = sponsoredAllowance(
        async () => read({ uses: 5 - call }),
        () => splits[call++]!.promise,
      )
      listen(allowance)
      await flush()
      allowance.refresh()
      await flush()
      expect(allowance.snapshot.get()).toMatchObject({ state: { available: 4 } })
      splits[0]!.resolve({ yours: 3, depositAddresses: 2 })
      await flush()
      expect(usageOf(allowance)).toBeUndefined()
      splits[1]!.resolve({ yours: 3, depositAddresses: 3 })
      await flush()
      expect(usageOf(allowance)).toEqual({ yours: 3, depositAddresses: 3 })
    })

    it("keeps the last split under a new count until that count's own lands", async () => {
      const splits = [
        deferred<AllowanceUsage | undefined>(),
        deferred<AllowanceUsage | undefined>(),
      ]
      let call = 0
      const allowance = sponsoredAllowance(
        async () => read({ uses: 5 - call }),
        () => splits[call++]!.promise,
      )
      listen(allowance)
      await flush()
      splits[0]!.resolve({ yours: 3, depositAddresses: 2 })
      await flush()
      allowance.refresh()
      await flush()
      expect(allowance.snapshot.get()).toMatchObject({ state: { available: 4 }, refreshing: false })
      expect(usageOf(allowance)).toEqual({ yours: 3, depositAddresses: 2 })
      splits[1]!.resolve({ yours: 3, depositAddresses: 3 })
      await flush()
      expect(usageOf(allowance)).toEqual({ yours: 3, depositAddresses: 3 })
    })

    it("keeps the count when the split fails", async () => {
      const allowance = sponsoredAllowance(
        async () => read({ uses: 5 }),
        async () => {
          throw new Error("PXE sync failed")
        },
      )
      listen(allowance)
      await flush()
      await flush()
      expect(allowance.snapshot.get()).toMatchObject({ status: "ready", state: { available: 5 } })
      expect(usageOf(allowance)).toBeUndefined()
    })
  })
})
