// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import { debouncedLookup } from "../../src/engine/debouncedLookup"
import { valueOf } from "../../src/engine/resource"
import { memoryStore } from "../../src/engine/store"
import { fakeClock, flush } from "./taskTable"

const DELAY = 350

function lookupOver(initial: string | undefined) {
  const key = memoryStore<string | undefined>(initial)
  const reads: { key: string; signal: AbortSignal; answer(v: string): void; fail(): void }[] = []
  const read = vi.fn(
    (k: string, signal: AbortSignal) =>
      new Promise<string>((resolve, reject) =>
        reads.push({ key: k, signal, answer: resolve, fail: () => reject(new Error("down")) }),
      ),
  )
  return { key, reads, read, lookup: debouncedLookup("name", key, DELAY, read) }
}

describe("debouncedLookup", () => {
  fakeClock()

  it("reads a key once it has held for the delay", async () => {
    const { reads, lookup } = lookupOver("alice")
    await vi.advanceTimersByTimeAsync(DELAY - 1)
    expect(reads).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads.map((r) => r.key)).toEqual(["alice"])
    reads[0].answer("free")
    await flush()
    expect(valueOf(lookup)).toBe("free")
  })

  it("restarts the wait on a new key and reads only the last one", async () => {
    const { key, reads, lookup } = lookupOver("a")
    await vi.advanceTimersByTimeAsync(DELAY - 1)
    key.set("ab")
    await vi.advanceTimersByTimeAsync(DELAY - 1)
    key.set("abc")
    await vi.advanceTimersByTimeAsync(DELAY)
    expect(reads.map((r) => r.key)).toEqual(["abc"])
    expect(lookup.get().status).toBe("pending")
  })

  it("aborts a read in flight on a new key and drops its late answer", async () => {
    const { key, reads, lookup } = lookupOver("old")
    await vi.advanceTimersByTimeAsync(DELAY)
    reads[0].answer("first")
    await flush()
    expect(valueOf(lookup)).toBe("first")

    key.set("older")
    expect(lookup.get().status).toBe("pending")
    await vi.advanceTimersByTimeAsync(DELAY)
    key.set("new")
    expect(reads[1].signal.aborted).toBe(true)
    reads[1].answer("late")
    await vi.advanceTimersByTimeAsync(DELAY)
    reads[2].answer("current")
    await flush()
    expect(valueOf(lookup)).toBe("current")
  })

  it("stays pending without reading while the key is undefined", async () => {
    const { key, read, lookup } = lookupOver(undefined)
    await vi.advanceTimersByTimeAsync(DELAY * 4)
    expect(read).not.toHaveBeenCalled()
    expect(lookup.get().status).toBe("pending")

    key.set("bob")
    key.set(undefined)
    await vi.advanceTimersByTimeAsync(DELAY * 4)
    expect(read).not.toHaveBeenCalled()
    expect(lookup.get().status).toBe("pending")
  })

  it("holds a failed read until retry", async () => {
    const { reads, lookup } = lookupOver("carol")
    await vi.advanceTimersByTimeAsync(DELAY)
    reads[0].fail()
    await flush()
    expect(lookup.get().status).toBe("failed")
    await vi.advanceTimersByTimeAsync(DELAY * 10)
    expect(reads).toHaveLength(1)

    lookup.retry()
    await vi.advanceTimersByTimeAsync(DELAY)
    reads[1].answer("back")
    await flush()
    expect(valueOf(lookup)).toBe("back")
  })

  it("stops hearing the key and aborts its read on close", async () => {
    const { key, reads, read, lookup } = lookupOver("dave")
    await vi.advanceTimersByTimeAsync(DELAY)
    lookup.close()
    expect(reads[0].signal.aborted).toBe(true)
    key.set("erin")
    await vi.advanceTimersByTimeAsync(DELAY * 4)
    expect(read).toHaveBeenCalledTimes(1)
    expect(lookup.get().status).toBe("pending")
  })
})
