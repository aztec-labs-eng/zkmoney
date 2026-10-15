import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../src/config/oxideTuple", () => ({ l1PublicClient: vi.fn() }))
vi.mock("../src/features/token/oxideToken", () => ({ portalContract: vi.fn() }))

const { watchForFreeze } = await import("../src/features/migration/freezeWatch")

const tuple = (portal: string) => ({ portal } as never)

describe("watchForFreeze", () => {
  afterEach(() => vi.useRealTimers())

  it("reports the first freeze once, then stops polling", async () => {
    vi.useFakeTimers()
    const isFrozen = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("rpc down"))
      .mockResolvedValue(true)
    const onFrozen = vi.fn()
    watchForFreeze([tuple("0xa")], onFrozen, 1_000, isFrozen)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(onFrozen).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(onFrozen).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(isFrozen).toHaveBeenCalledTimes(3)
  })

  it("reports nothing after it is stopped", async () => {
    vi.useFakeTimers()
    const onFrozen = vi.fn()
    const stop = watchForFreeze([tuple("0xa")], onFrozen, 1_000, async () => true)
    stop()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(onFrozen).not.toHaveBeenCalled()
  })
})
