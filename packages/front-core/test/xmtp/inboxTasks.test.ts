/**
 * The inbox's Tasks over a driver that counts its runs: the probe every 5 s and the full sweep every
 * 2 min, each paused while the page is hidden, and the message stream, held until it closes, opened
 * again 5 s later, and backed off while it fails to open.
 */
import { afterEach, expect, it, vi } from "vitest"
import { startRuntime } from "../../src/engine/runtime/runtime"
import type { XmtpInboxReceiverDriver } from "../../src/xmtp/inboxDriver"
import { INBOX_PROBE_MS, INBOX_SWEEP_MS, inboxTasks } from "../../src/xmtp/inboxTasks"
import { fakeClock, flush, later, periodicSteps, sessions, table } from "../engine/taskTable"

fakeClock()

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
})

type Driver = Pick<XmtpInboxReceiverDriver, "stream" | "probeOnce" | "pollOnce">

/** The inbox's Tasks in a runtime per session; `close` ends the stream held now. */
function harness() {
  const h = sessions(startRuntime)
  const driver = later<Driver>("xmtpInboxDriver")
  const runs = { probe: 0, sweep: 0, stream: 0 }
  const stalled = new Set<keyof typeof runs>()
  let opens = true
  let close = () => {}
  const cycle = (name: "probe" | "sweep") => {
    runs[name]++
    return stalled.has(name) ? new Promise<void>(() => {}) : Promise.resolve()
  }
  const fake: Driver = {
    probeOnce: () => cycle("probe"),
    pollOnce: () => cycle("sweep"),
    stream: (signal) => {
      runs.stream++
      if (stalled.has("stream")) return new Promise<void>(() => {})
      if (!opens) return Promise.reject(new Error("offline"))
      return new Promise<void>((resolve) => {
        close = resolve
        signal.addEventListener("abort", () => resolve(), { once: true })
      })
    },
  }
  h.tasks.push(...inboxTasks(driver.service))
  ends.push(h.end)
  return {
    h,
    runs,
    ready: () => driver.ready(fake),
    close: () => close(),
    opening: (works: boolean) => void (opens = works),
    stall: (name: keyof typeof runs) => void stalled.add(name),
  }
}

it("probes every 5 s while shown, and pauses while hidden", async () => {
  const { h, runs, ready } = harness()
  await table(periodicSteps(h, ready, INBOX_PROBE_MS), () => runs.probe)
})

it("sweeps every 2 min while shown, and pauses while hidden", async () => {
  const { h, runs, ready } = harness()
  await table(periodicSteps(h, ready, INBOX_SWEEP_MS), () => runs.sweep)
})

it.each(["probe", "sweep", "stream"] as const)(
  "a %s that stalls lets go when the page hides, and showing runs the next at once",
  async (name) => {
    const { h, runs, ready, stall } = harness()
    stall(name)
    h.start()
    ready()
    await flush()
    expect(runs[name]).toBe(1)

    h.hide()
    await flush()
    h.show()
    await flush()
    expect(runs[name]).toBe(2)
  },
)

/** Checks that the next stream opens exactly `ms` from now, and not a millisecond before. */
async function opensAfter(runs: { stream: number }, ms: number) {
  const before = runs.stream
  await vi.advanceTimersByTimeAsync(ms - 1)
  expect(runs.stream).toBe(before)
  await vi.advanceTimersByTimeAsync(1)
  expect(runs.stream).toBe(before + 1)
}

it("opens a stream 5 s after one closes, and backs off from 5 s up to 5 min while one fails to open", async () => {
  const { h, runs, ready, close, opening } = harness()
  h.start()
  ready()
  await flush()
  expect(runs.stream).toBe(1)

  close()
  await opensAfter(runs, 5_000)

  opening(false)
  close()
  await opensAfter(runs, 5_000)
  for (const ms of [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000])
    await opensAfter(runs, ms)

  opening(true)
  await opensAfter(runs, 300_000)
  const held = runs.stream
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(runs.stream).toBe(held)

  close()
  await opensAfter(runs, 5_000)
})

it("hiding the page ends the stream, and showing it opens one at once", async () => {
  const { h, runs, ready } = harness()
  h.start()
  ready()
  await flush()
  expect(runs.stream).toBe(1)

  h.hide()
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(runs.stream).toBe(1)

  h.show()
  await flush()
  expect(runs.stream).toBe(2)
})
