import { afterEach, describe, expect, it, vi } from "vitest"
import { clockPasses, createClock, lapTimer } from "../../../src/engine/store/clock"
import { legacyRecords } from "../../../src/engine/store/recordSource"
import { memoryStore } from "../../../src/engine/store/store"

afterEach(() => vi.useRealTimers())

describe("createClock", () => {
  it("ticks on the period while read, and stops once nothing reads it", () => {
    vi.useFakeTimers({ now: 1_000 })
    const clock = createClock(1_000, () => Date.now())
    const seen: number[] = []
    const off = clock.subscribe(() => seen.push(clock.get()))
    vi.advanceTimersByTime(2_500)
    expect(seen).toEqual([2_000, 3_000])
    off()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(5_000)
    expect(seen).toEqual([2_000, 3_000])
    expect(clock.get()).toBe(8_000)
  })

  it("stops while the page is hidden, and ticks at once on its return", () => {
    vi.useFakeTimers({ now: 1_000 })
    const visible = memoryStore(true)
    const clock = createClock(1_000, () => Date.now(), visible.readonly)
    const seen: number[] = []
    const off = clock.subscribe(() => seen.push(clock.get()))
    vi.advanceTimersByTime(1_500)
    visible.set(false)
    vi.advanceTimersByTime(5_000)
    expect(seen).toEqual([2_000])
    expect(vi.getTimerCount()).toBe(0)
    visible.set(true)
    expect(seen).toEqual([2_000, 7_000])
    off()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("stops when its last reader leaves on the tick it is told of", () => {
    vi.useFakeTimers({ now: 1_000 })
    const clock = createClock(1_000, () => Date.now())
    const seen: number[] = []
    const off = clock.subscribe(() => {
      seen.push(clock.get())
      off()
    })
    vi.advanceTimersByTime(1_000)
    expect(seen).toEqual([2_000])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe("legacyRecords", () => {
  it("mirrors the source and hydrates once its load settles, failed or not", async () => {
    let listener: (records: number[]) => void = () => {}
    const store = legacyRecords({
      list: () => [1],
      load: () => Promise.reject(new Error("locked")),
      isLoaded: () => false,
      onListChanged: (l) => ((listener = l), () => {}),
    })
    expect(store.get()).toEqual({ records: [1], hydrated: false, failed: false })
    listener([1, 2])
    expect(store.get().records).toEqual([1, 2])
    await Promise.resolve()
    await Promise.resolve()
    expect(store.get()).toEqual({ records: [1], hydrated: true, failed: true })
  })

  it("reads failed while the source can't read, and clears it once a later load lists the records", async () => {
    let listener: (records: number[]) => void = () => {}
    let loaded = false
    const store = legacyRecords({
      list: () => [],
      load: async () => {},
      isLoaded: () => loaded,
      onListChanged: (l) => ((listener = l), () => {}),
    })
    await vi.waitFor(() => expect(store.get()).toMatchObject({ hydrated: true, failed: true }))
    loaded = true
    listener([1])
    expect(store.get()).toEqual({ records: [1], hydrated: true, failed: false })
  })
})

describe("lapTimer", () => {
  it("measures from creation to the first call, then between calls, on the clock it is given", () => {
    let at = 1_000
    const lap = lapTimer(() => at)
    at = 1_250
    expect(lap()).toBe(250)
    at = 1_400
    expect(lap()).toBe(150)
  })
})

describe("clockPasses", () => {
  it("settles true once the clock reads the time, then stops reading it", async () => {
    vi.useFakeTimers({ now: 1_000 })
    const clock = createClock(1_000, () => Date.now())
    let passed: boolean | undefined
    void clockPasses(clock, 3_500).then((value) => (passed = value))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(passed).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(passed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("settles false once its signal aborts, then stops reading the clock", async () => {
    vi.useFakeTimers({ now: 1_000 })
    const clock = createClock(1_000, () => Date.now())
    const stop = new AbortController()
    const passes = clockPasses(clock, 10_000, stop.signal)
    await vi.advanceTimersByTimeAsync(2_000)
    stop.abort()
    expect(await passes).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(await clockPasses(clock, 0, stop.signal)).toBe(false)
  })

  it("lets go of a clock that moved past the time as the wait first read it", async () => {
    vi.useFakeTimers({ now: 1_000 })
    const clock = createClock(1_000, () => Date.now())
    vi.setSystemTime(6_000)
    expect(await clockPasses(clock, 5_000)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})
