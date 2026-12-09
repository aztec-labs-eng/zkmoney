import { afterEach, describe, expect, it, vi } from "vitest"
import { barretenbergThreads, threadsLoad } from "../src/platform/threads"

/** A probe worker that answers as `answer` says, and remembers whether it was ended. */
function probeWorker(answer: "loaded" | "refused" | "error" | "silent") {
  const started: { terminated: boolean }[] = []
  class Probe {
    onmessage: ((event: MessageEvent<unknown>) => void) | null = null
    onerror: (() => void) | null = null
    readonly record = { terminated: false }
    constructor() {
      started.push(this.record)
      queueMicrotask(() => {
        if (answer === "loaded") this.onmessage?.({ data: true } as MessageEvent<unknown>)
        if (answer === "refused") this.onmessage?.({ data: false } as MessageEvent<unknown>)
        if (answer === "error") this.onerror?.()
      })
    }
    terminate() {
      this.record.terminated = true
    }
  }
  vi.stubGlobal("Worker", Probe)
  return started
}

afterEach(() => vi.unstubAllGlobals())

describe("threadsLoad", () => {
  it("starts no worker on a page without shared memory", async () => {
    const started = probeWorker("loaded")
    vi.stubGlobal("crossOriginIsolated", false)
    expect(await threadsLoad()).toBe(false)
    expect(started).toEqual([])
  })

  it.each([
    { answer: "loaded", loaded: true },
    { answer: "refused", loaded: false },
    { answer: "error", loaded: false },
    { answer: "silent", loaded: false },
  ] as const)(
    "answers $loaded when the probe's worker is $answer, and ends it",
    async ({ answer, loaded }) => {
      const started = probeWorker(answer)
      vi.stubGlobal("crossOriginIsolated", true)
      expect(await threadsLoad(20)).toBe(loaded)
      expect(started).toEqual([{ terminated: true }])
    },
  )
})

describe("barretenbergThreads", () => {
  it("keeps bb.js on one thread unless its threads load", () => {
    expect(barretenbergThreads(false)).toEqual({ threads: 1 })
    expect(barretenbergThreads(true)).toEqual({})
  })
})
