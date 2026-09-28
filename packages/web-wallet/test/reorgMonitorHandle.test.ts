import { describe, expect, it, vi } from "vitest"
import type { ReorgMonitor } from "@obsidion/front-core"
import {
  disposeReorgMonitor,
  registerReorgMonitor,
  retireReorgMonitor,
} from "../src/features/notifications/reorgMonitorHandle"

/** A monitor whose disposal finishes when the test says so. */
function fakeMonitor() {
  let finish!: () => void
  const done = new Promise<void>((resolve) => (finish = resolve))
  return { monitor: { dispose: () => done } as unknown as ReorgMonitor, finish }
}

describe("reorgMonitorHandle", () => {
  it("the shutdown waits for the running monitor and for a retired one still finishing its pass", async () => {
    const retired = fakeMonitor()
    const running = fakeMonitor()
    registerReorgMonitor(retired.monitor)
    retireReorgMonitor(retired.monitor)
    registerReorgMonitor(running.monitor)
    let done = false
    const shutdown = disposeReorgMonitor().then(() => {
      done = true
    })
    await Promise.resolve()
    expect(done).toBe(false)
    running.finish()
    await Promise.resolve()
    await Promise.resolve()
    expect(done).toBe(false)
    retired.finish()
    await shutdown
    expect(done).toBe(true)
  })

  it("resolves at once with nothing registered", async () => {
    await expect(disposeReorgMonitor()).resolves.toBeUndefined()
  })

  it("a monitor registered after the shutdown is disposed at once", async () => {
    await disposeReorgMonitor()
    const late = fakeMonitor()
    const dispose = vi.spyOn(late.monitor, "dispose")
    registerReorgMonitor(late.monitor)
    expect(dispose).toHaveBeenCalledTimes(1)
    late.finish()
    await disposeReorgMonitor()
  })
})
