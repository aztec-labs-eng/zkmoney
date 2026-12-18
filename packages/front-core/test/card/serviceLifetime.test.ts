import { expect, it, vi } from "vitest"
import { service } from "../../src/engine/runtime/service"

it("cancels expiry refresh when the Service closes", async () => {
  vi.useFakeTimers()
  let builds = 0
  const session = service(
    "expiring",
    { from: [], retry: "manual", refreshAfterMs: () => 10 },
    async () => ++builds,
  )
  try {
    await expect(session.ready()).resolves.toBe(1)
    await vi.advanceTimersByTimeAsync(10)
    await expect(session.ready()).resolves.toBe(2)
    session.close()
    await vi.advanceTimersByTimeAsync(100)
    expect(builds).toBe(2)
  } finally {
    session.close()
    vi.useRealTimers()
  }
})

it("disposes a late session value after close without starting an expiry timer", async () => {
  vi.useFakeTimers()
  let resolve!: (value: number) => void
  const dispose = vi.fn()
  const build = vi.fn(
    () =>
      new Promise<number>((done) => {
        resolve = done
      }),
  )
  const session = service(
    "closing",
    { from: [], retry: "manual", refreshAfterMs: () => 10, dispose },
    build,
  )
  try {
    await Promise.resolve()
    session.close()
    resolve(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(dispose).toHaveBeenCalledWith(1)
    expect(build).toHaveBeenCalledTimes(1)
  } finally {
    session.close()
    vi.useRealTimers()
  }
})
