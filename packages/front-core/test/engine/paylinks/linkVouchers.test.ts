// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { describe, expect, it, vi } from "vitest"
import {
  assertVoucherPays,
  linkVouchers,
  newLinkVouchers,
} from "../../../src/engine/paylinks/linkVouchers"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"
import { fakeClock, flush } from "../taskTable"

const pageQuery = () =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })

describe("linkVouchers", () => {
  fakeClock()

  it("fails a read still out at its deadline, and keeps its late answer out", async () => {
    let answer!: (uses: number) => void
    const read = vi.fn(() => new Promise<number>((resolve) => (answer = resolve)))
    const entry = linkVouchers(pageQuery(), {}, read)("frag", undefined, 12_000)
    const off = entry.subscribe(() => {})
    await vi.advanceTimersByTimeAsync(12_000)
    expect(entry.get().status).toBe("failed")

    answer(1)
    await flush()
    expect(entry.get().status).toBe("failed")
    off()
  })

  it("lets go of a read's deadline once a refresh aborts the read", async () => {
    const read = vi.fn(() => new Promise<number>(() => {}))
    const entry = linkVouchers(pageQuery(), {}, read)("frag", undefined, 12_000)
    const off = entry.subscribe(() => {})
    await flush()
    const waits = vi.getTimerCount()
    entry.refresh()
    await flush()
    expect(read).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(waits)
    off()
  })
})

describe.each([
  [
    "linkVouchers",
    (read: () => Promise<never>) => linkVouchers(pageQuery(), {}, read)("frag", "0xt", 12_000),
  ],
  ["newLinkVouchers", (read: () => Promise<never>) => newLinkVouchers(pageQuery(), read)],
] as const)("%s", (_, entryOf) => {
  fakeClock()

  // Each screen that opens reads afresh, as each mount did before the read was shared.
  it("reads once for readers at the same time, and again for the next reader", async () => {
    const read = vi.fn(async () => 1 as never)
    const entry = entryOf(read)
    const first = entry.subscribe(() => {})
    const second = entry.subscribe(() => {})
    await flush()
    expect(read).toHaveBeenCalledTimes(1)
    first()
    second()

    const again = entry.subscribe(() => {})
    await flush()
    expect(read).toHaveBeenCalledTimes(2)
    expect(entry.get()).toMatchObject({ status: "ready", refreshing: false })
    again()
  })
})

describe("assertVoucherPays", () => {
  const rail = { allowance: 250n }

  it("passes a batch that charges the voucher's whole allowance", () => {
    expect(() => assertVoucherPays(rail, 250n)).not.toThrow()
  })

  it("refuses a batch that charges more: only cheaper gas sends it", () => {
    expect(() => assertVoucherPays(rail, 251n)).toThrow(
      expect.objectContaining({ code: "sponsorship.feesTooHigh" }),
    )
  })
})
