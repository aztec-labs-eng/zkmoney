import { afterEach, describe, expect, it, vi } from "vitest"

import { registerReceiveCatchUp, runReceiveCatchUp } from "../../src/backend/receiveCatchUp"

describe("receiveCatchUp", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("runs every registered trigger", async () => {
    const a = vi.fn(async () => {})
    const b = vi.fn(async () => {})
    const offA = registerReceiveCatchUp(a)
    const offB = registerReceiveCatchUp(b)

    await runReceiveCatchUp()

    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(1)
    offA()
    offB()
  })

  it("runs triggers sequentially (no overlap)", async () => {
    const order: string[] = []
    const first = vi.fn(async () => {
      order.push("first:start")
      await Promise.resolve()
      order.push("first:end")
    })
    const second = vi.fn(async () => {
      order.push("second:start")
      order.push("second:end")
    })
    const off1 = registerReceiveCatchUp(first)
    const off2 = registerReceiveCatchUp(second)

    await runReceiveCatchUp()

    // second must not start until first fully resolves.
    expect(order).toEqual(["first:start", "first:end", "second:start", "second:end"])
    off1()
    off2()
  })

  it("runs triggers in ascending order regardless of registration order", async () => {
    const calls: string[] = []
    // Register the higher-order trigger FIRST to prove order, not insertion,
    // decides execution.
    const offPoller = registerReceiveCatchUp(async () => {
      calls.push("poller")
    }, 1)
    const offDriver = registerReceiveCatchUp(async () => {
      calls.push("driver")
    }, 0)

    await runReceiveCatchUp()

    expect(calls).toEqual(["driver", "poller"])
    offPoller()
    offDriver()
  })

  it("a throwing trigger is logged and does not block the others", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const boom = vi.fn(async () => {
      throw new Error("boom")
    })
    const after = vi.fn(async () => {})
    const offBoom = registerReceiveCatchUp(boom)
    const offAfter = registerReceiveCatchUp(after)

    await expect(runReceiveCatchUp()).resolves.toBeUndefined()
    expect(after).toHaveBeenCalledTimes(1)
    offBoom()
    offAfter()
  })

  it("unregister removes the trigger", async () => {
    const fn = vi.fn(async () => {})
    const off = registerReceiveCatchUp(fn)
    off()

    await runReceiveCatchUp()

    expect(fn).not.toHaveBeenCalled()
  })
})
