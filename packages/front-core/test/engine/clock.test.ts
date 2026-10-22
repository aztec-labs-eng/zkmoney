import { afterEach, describe, expect, it, vi } from "vitest"
import { createClock } from "../../src/engine/clock"
import { legacyRecords } from "../../src/engine/recordSource"
import { memoryStore, switched } from "../../src/engine/store"

afterEach(() => vi.useRealTimers())

describe("createClock", () => {
  it("ticks on the period while read, and stops once nothing reads it", () => {
    vi.useFakeTimers({ now: 1_000 })
    const clock = createClock(1_000)
    const seen: number[] = []
    const off = clock.subscribe(() => seen.push(clock.get()))
    vi.advanceTimersByTime(2_500)
    expect(seen).toEqual([2_000, 3_000])
    off()
    vi.advanceTimersByTime(5_000)
    expect(seen).toEqual([2_000, 3_000])
    expect(clock.get()).toBe(8_000)
  })
})

describe("switched", () => {
  it("follows the store its source names", () => {
    const a = memoryStore(1)
    const b = memoryStore(2)
    const current = memoryStore(a.readonly)
    const value = switched(current.readonly, (store) => store)
    const seen: number[] = []
    value.subscribe(() => seen.push(value.get()))
    current.set(b.readonly)
    a.set(10)
    b.set(20)
    expect(seen).toEqual([2, 20])
  })
})

describe("legacyRecords", () => {
  it("mirrors the source and hydrates once its load settles, failed or not", async () => {
    let listener: (records: number[]) => void = () => {}
    const store = legacyRecords({
      list: () => [1],
      load: () => Promise.reject(new Error("locked")),
      onListChanged: (l) => ((listener = l), () => {}),
    })
    expect(store.get()).toEqual({ records: [1], hydrated: false })
    listener([1, 2])
    expect(store.get().records).toEqual([1, 2])
    await Promise.resolve()
    await Promise.resolve()
    expect(store.get()).toEqual({ records: [1], hydrated: true })
  })
})
