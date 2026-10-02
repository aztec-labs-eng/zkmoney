import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { untilAddressPublished } from "../src/features/deposit/addressPublication"

describe("untilAddressPublished", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("resolves once the address reads published, polling through failed reads", async () => {
    const addressPublished = vi
      .fn<(tag: string, address: string) => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("storage"))
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true)
    const done = vi.fn()
    void untilAddressPublished(
      { addressPublished },
      "alice",
      "0xa",
      new AbortController().signal,
    ).then(done)

    await vi.advanceTimersByTimeAsync(20_000)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(done).toHaveBeenCalledOnce()
    expect(addressPublished).toHaveBeenCalledTimes(3)
    expect(addressPublished).toHaveBeenCalledWith("alice", "0xa")
  })

  it("rejects with the abort reason while a read is outstanding and ignores its late answer", async () => {
    let answer: (published: boolean) => void = () => {}
    const addressPublished = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)))
    const controller = new AbortController()
    const waited = untilAddressPublished({ addressPublished }, "alice", "0xa", controller.signal)
    const outcome = waited.then(
      () => "resolved",
      (reason: unknown) => reason,
    )

    await vi.advanceTimersByTimeAsync(10_000)
    controller.abort("left")
    answer(true)
    expect(await outcome).toBe("left")
    await vi.advanceTimersByTimeAsync(30_000)
    expect(addressPublished).toHaveBeenCalledOnce()
  })

  it("rejects at once on an aborted signal without a read", async () => {
    const addressPublished = vi.fn(async () => true)
    const controller = new AbortController()
    controller.abort("left")
    await expect(
      untilAddressPublished({ addressPublished }, "alice", "0xa", controller.signal),
    ).rejects.toBe("left")
    await vi.advanceTimersByTimeAsync(10_000)
    expect(addressPublished).not.toHaveBeenCalled()
  })
})
