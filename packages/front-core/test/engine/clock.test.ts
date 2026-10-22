import { afterEach, describe, expect, it, vi } from "vitest"
import { createClock } from "../../src/engine/clock"
import { changesOf, processingStates, legacyRecords } from "../../src/engine/recordSource"
import { memoryStore, derived, switched } from "../../src/engine/store"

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

describe("sources that arrive late", () => {
  it("reads a load that finished between the first read and the subscribe", () => {
    let loaded = false
    const listeners = new Set<() => void>()
    const finish = () => ((loaded = true), listeners.forEach((l) => l()))
    const watch = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
    const view = derived([changesOf(watch)], () => ({ loaded }))
    expect(view.get().loaded).toBe(false)
    finish()
    const seen: boolean[] = []
    view.subscribe(() => seen.push(view.get().loaded))
    expect(view.get().loaded).toBe(true)
    expect(seen).toEqual([true])
  })

  it("uses a processing source that appears after the first read", () => {
    const deposits = memoryStore({ records: [{ sipaAddress: "0xAA" }] as never[], hydrated: true })
    let source: { stateFor: () => unknown; subscribe: () => () => void } | undefined = undefined
    const states = processingStates(deposits.readonly, () => source as never)
    states.subscribe(() => {})
    expect(states.get().size).toBe(0)
    const waiting = { reason: { kind: "checking" } }
    source = { stateFor: () => waiting, subscribe: () => () => {} }
    deposits.set({ ...deposits.get() })
    expect(states.get().get("0xaa")).toBe(waiting)
  })
})
