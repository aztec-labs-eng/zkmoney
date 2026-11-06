// @vitest-environment node
/** A debounced lookup reads a key once it holds, and drops what a newer key replaces. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { keyedLookup, lookupOf } from "../../src/hooks/keyedLookup"

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const timing = { delayMs: 300 }

function held(read: (key: string) => Promise<string>, lateMs?: number) {
  const lookup = keyedLookup(read)
  const stop = lookup.hold("a", { ...timing, lateMs })
  return { lookup, stop, status: () => lookup.state.get()?.status }
}

describe("keyedLookup", () => {
  it("reads the key only once it has held for the delay", async () => {
    const read = vi.fn(async (k: string) => `${k}!`)
    const { lookup } = held(read)
    await vi.advanceTimersByTimeAsync(299)
    expect(read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(lookup.state.get()).toEqual({ key: "a", status: "answered", value: "a!" })
  })

  it("never reads, or answers, once stopped", async () => {
    let answer!: (v: string) => void
    const read = vi.fn(() => new Promise<string>((r) => (answer = r)))
    held(read).stop()
    await vi.advanceTimersByTimeAsync(300)
    expect(read).not.toHaveBeenCalled()

    const late = held(read)
    await vi.advanceTimersByTimeAsync(300)
    late.stop()
    answer("stale")
    await vi.runAllTimersAsync()
    expect(late.lookup.state.get()).toBeUndefined()
  })

  it("reads late while the answer is out past lateMs, then answers", async () => {
    let answer!: (v: string) => void
    const { status } = held(() => new Promise<string>((r) => (answer = r)), 1000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(status()).toBe("late")
    answer("a!")
    await vi.advanceTimersByTimeAsync(0)
    expect(status()).toBe("answered")
  })

  it("never reads late once stopped or answered", async () => {
    const stopped = held(() => new Promise<string>(() => {}), 1000)
    stopped.stop()
    const answered = held(async () => "a!", 1000)
    await vi.advanceTimersByTimeAsync(2000)
    expect(stopped.status()).toBeUndefined()
    expect(answered.status()).toBe("answered")
  })

  it("reports a failed read as failed", async () => {
    const { status } = held(() => Promise.reject(new Error("rpc down")))
    await vi.advanceTimersByTimeAsync(300)
    expect(status()).toBe("failed")
  })

  it("reads a cleared and re-entered key again, never showing its old answer", async () => {
    const read = vi.fn(async (k: string) => `${k}!`)
    const { lookup } = held(read)
    await vi.advanceTimersByTimeAsync(300)
    expect(lookupOf("a", lookup.state.get())).toMatchObject({ status: "answered" })
    lookup.hold(undefined, timing)
    expect(lookupOf(undefined, lookup.state.get())).toEqual({ status: "idle" })
    lookup.hold("a", timing)
    expect(lookupOf("a", lookup.state.get())).toEqual({ status: "waiting", late: false })
    await vi.advanceTimersByTimeAsync(300)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it("drops a pending read's answer once a new key replaces it", async () => {
    const answers = new Map<string, (v: string) => void>()
    const lookup = keyedLookup((k: string) => new Promise<string>((r) => answers.set(k, r)))
    lookup.hold("a", timing)
    await vi.advanceTimersByTimeAsync(300)
    lookup.hold("b", timing)
    answers.get("a")?.("a!")
    await vi.advanceTimersByTimeAsync(0)
    expect(lookup.state.get()).toBeUndefined()
    await vi.advanceTimersByTimeAsync(300)
    answers.get("b")?.("b!")
    await vi.advanceTimersByTimeAsync(0)
    expect(lookup.state.get()).toEqual({ key: "b", status: "answered", value: "b!" })
  })

  it("calls the read given last, even one given during the wait", async () => {
    const first = vi.fn(async () => "first")
    const { lookup } = held(first)
    await vi.advanceTimersByTimeAsync(100)
    lookup.reads(async () => "last")
    await vi.advanceTimersByTimeAsync(200)
    expect(first).not.toHaveBeenCalled()
    expect(lookup.state.get()).toMatchObject({ status: "answered", value: "last" })
  })
})

describe("lookupOf", () => {
  it("is idle without a key, and waiting while the state answers another key", () => {
    expect(lookupOf(undefined)).toEqual({ status: "idle" })
    expect(lookupOf("b", { key: "a", status: "answered", value: "a!" })).toEqual({
      status: "waiting",
      late: false,
    })
    expect(lookupOf("a", { key: "a", status: "late" })).toEqual({ status: "waiting", late: true })
  })
})
