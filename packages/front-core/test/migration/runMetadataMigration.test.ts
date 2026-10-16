import { afterEach, describe, expect, it, vi } from "vitest"
import { runMetadataMigration } from "../../src/core/migration/runMetadataMigration"
import type { MetadataMigrationController } from "../../src/core/migration/MetadataMigrationController"

afterEach(() => vi.useRealTimers())

describe("authorized migration run", () => {
  it("continues through message waits and stops on an error a retry repeats", async () => {
    vi.useFakeTimers()
    const advance = vi
      .fn()
      .mockResolvedValueOnce({ phase: "awaitingMessages" })
      .mockResolvedValueOnce({ phase: "needsAttention", error: "reverted", halt: "chain" })
    const run = runMetadataMigration({ advance } as unknown as MetadataMigrationController, {
      signal: new AbortController().signal,
      pollMs: 10,
    })
    await vi.advanceTimersByTimeAsync(10)
    expect(await run).toMatchObject({ phase: "needsAttention" })
    expect(advance.mock.calls).toEqual([
      [true, expect.any(AbortSignal), { observeOnly: false, onPrepared: expect.any(Function) }],
      [false, expect.any(AbortSignal), { observeOnly: false }],
    ])
    await vi.advanceTimersByTimeAsync(100)
    expect(advance).toHaveBeenCalledTimes(2)
  })

  it("tries a failed step again by itself once the user's approvals are given", async () => {
    vi.useFakeTimers()
    const advance = vi
      .fn()
      .mockImplementationOnce(async (_start, _signal, { onPrepared }) => {
        onPrepared()
        return { phase: "needsAttention", error: "relayer unavailable" }
      })
      .mockResolvedValueOnce({ phase: "needsAttention", error: "relayer unavailable" })
      .mockResolvedValueOnce({ phase: "done" })
    const run = runMetadataMigration({ advance } as unknown as MetadataMigrationController, {
      signal: new AbortController().signal,
      pollMs: 10,
    })
    await vi.advanceTimersByTimeAsync(30)
    expect(await run).toMatchObject({ phase: "done" })
    expect(advance.mock.calls.map(([start]) => start)).toEqual([true, false, false])
  })

  it("leaves a failure among the user's approvals, and a stale plan, to the user", async () => {
    vi.useFakeTimers()
    const refused = vi.fn().mockResolvedValueOnce({ phase: "needsAttention", error: "NotAllowed" })
    const stale = vi
      .fn()
      .mockResolvedValueOnce({ phase: "awaitingMessages" })
      .mockResolvedValueOnce({ phase: "needsAttention", error: "changed", stale: true })
    for (const advance of [refused, stale]) {
      const run = runMetadataMigration({ advance } as unknown as MetadataMigrationController, {
        signal: new AbortController().signal,
        pollMs: 10,
      })
      await vi.advanceTimersByTimeAsync(100)
      expect(await run).toMatchObject({ phase: "needsAttention" })
    }
    expect(refused).toHaveBeenCalledTimes(1)
    expect(stale).toHaveBeenCalledTimes(2)
  })

  it("stops for the user once the retries run out", async () => {
    vi.useFakeTimers()
    const advance = vi.fn(async () => ({ phase: "needsAttention", error: "node unavailable" }))
    const run = runMetadataMigration({ advance } as unknown as MetadataMigrationController, {
      signal: new AbortController().signal,
      pollMs: 10,
      observeOnly: true,
    })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await run).toMatchObject({ phase: "needsAttention" })
    expect(advance).toHaveBeenCalledTimes(6)
  })

  it("observes without the user's start and stops once the run needs the user", async () => {
    vi.useFakeTimers()
    const advance = vi
      .fn()
      .mockResolvedValueOnce({ phase: "arriving" })
      .mockResolvedValueOnce({ phase: "recovering" })
    const run = runMetadataMigration({ advance } as unknown as MetadataMigrationController, {
      signal: new AbortController().signal,
      pollMs: 10,
      observeOnly: true,
    })
    await vi.advanceTimersByTimeAsync(10)
    expect(await run).toMatchObject({ phase: "recovering" })
    expect(advance.mock.calls).toEqual([
      [false, expect.any(AbortSignal), { observeOnly: true }],
      [false, expect.any(AbortSignal), { observeOnly: true }],
    ])
  })

  it("pauses after an in-flight step without starting another transaction", async () => {
    const abort = new AbortController()
    let finish!: (record: unknown) => void
    const advance = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const snapshot = { phase: "broadcasting", bootstrapTx: "saved-before-rpc" }
    const run = runMetadataMigration(
      { advance, getSnapshot: () => snapshot } as unknown as MetadataMigrationController,
      { signal: abort.signal },
    )
    abort.abort()
    finish(snapshot)
    expect(await run).toEqual(snapshot)
    expect(advance).toHaveBeenCalledTimes(1)
  })
})
