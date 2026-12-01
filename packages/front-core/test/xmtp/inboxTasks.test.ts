/**
 * The inbox's Tasks over a driver that counts its runs: the probe every 5 s and the full sweep every
 * 2 min, each paused while the page is hidden, and the message stream, held until it closes, opened
 * again 5 s later, and backed off while it fails to open.
 */
import { afterEach, expect, it, vi } from "vitest"
import { startRuntime } from "../../src/engine/runtime/runtime"
import type { XmtpInboxReceiverDriver } from "../../src/xmtp/inboxDriver"
import {
  INBOX_BACKOFF,
  INBOX_PROBE_MS,
  INBOX_REOPEN_MS,
  INBOX_SWEEP_MS,
  inboxTasks,
} from "../../src/xmtp/inboxTasks"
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
  let opens = true
  let close = () => {}
  const fake: Driver = {
    probeOnce: async () => void runs.probe++,
    pollOnce: async () => void runs.sweep++,
    stream: (signal) => {
      runs.stream++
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

it("opens a stream 5 s after one closes, and backs off from 5 s while one fails to open", async () => {
  const { h, runs, ready, close, opening } = harness()
  h.start()
  ready()
  await flush()
  expect(runs.stream).toBe(1)

  close()
  await vi.advanceTimersByTimeAsync(INBOX_REOPEN_MS - 1)
  expect(runs.stream).toBe(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(runs.stream).toBe(2)

  opening(false)
  close()
  await vi.advanceTimersByTimeAsync(INBOX_REOPEN_MS)
  expect(runs.stream).toBe(3)
  await vi.advanceTimersByTimeAsync(INBOX_BACKOFF.baseMs - 1)
  expect(runs.stream).toBe(3)
  await vi.advanceTimersByTimeAsync(1)
  expect(runs.stream).toBe(4)
  await vi.advanceTimersByTimeAsync(2 * INBOX_BACKOFF.baseMs)
  expect(runs.stream).toBe(5)

  opening(true)
  await vi.advanceTimersByTimeAsync(4 * INBOX_BACKOFF.baseMs)
  expect(runs.stream).toBe(6)
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(runs.stream).toBe(6)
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
