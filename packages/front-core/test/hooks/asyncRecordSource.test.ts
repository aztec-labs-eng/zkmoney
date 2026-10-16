import { afterEach, expect, it, vi } from "vitest"
import { asyncRecordSource } from "../../src/hooks/asyncRecordSource"

const flush = async () => {
  await Promise.resolve()
  await Promise.resolve()
}
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
const fixture = (read: () => Promise<number[]>) => {
  let refresh!: () => void
  const disconnect = vi.fn()
  const listen = vi.fn((listener: () => void) => {
    refresh = listener
    return disconnect
  })
  return { source: asyncRecordSource(read, listen), listen, disconnect, refresh: () => refresh() }
}

afterEach(() => vi.useRealTimers())

it("shares one initial read and source listener across observers and drops records after the last observer", async () => {
  const read = vi.fn(async () => [1])
  const { source, listen, disconnect } = fixture(read)
  const first = vi.fn()
  const second = vi.fn()
  const offFirst = source.subscribe(first)
  const offSecond = source.subscribe(second)
  await flush()
  expect(read).toHaveBeenCalledOnce()
  expect(listen).toHaveBeenCalledOnce()
  expect(source.getSnapshot()).toEqual({ records: [1], unavailable: false })
  expect(first).toHaveBeenCalledOnce()
  expect(second).toHaveBeenCalledOnce()
  offFirst()
  expect(disconnect).not.toHaveBeenCalled()
  offSecond()
  expect(disconnect).toHaveBeenCalledOnce()
  expect(source.getSnapshot()).toEqual({ records: null, unavailable: false })
  const offNext = source.subscribe(vi.fn())
  await flush()
  expect(read).toHaveBeenCalledTimes(2)
  offNext()
})

it("coalesces an update burst into one follow-up read and never publishes the invalidated result", async () => {
  const first = deferred<number[]>()
  const second = deferred<number[]>()
  const read = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const { source, refresh } = fixture(read)
  const observer = vi.fn()
  const off = source.subscribe(observer)
  for (let i = 0; i < 100; i++) refresh()
  expect(read).toHaveBeenCalledOnce()
  first.resolve([1])
  await flush()
  expect(read).toHaveBeenCalledTimes(2)
  expect(observer).not.toHaveBeenCalled()
  second.resolve([2])
  await flush()
  expect(source.getSnapshot().records).toEqual([2])
  expect(observer).toHaveBeenCalledOnce()
  off()
})

it("keeps the last good records during a failed refresh and recovers on its shared retry", async () => {
  vi.useFakeTimers()
  const read = vi
    .fn()
    .mockResolvedValueOnce([1])
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValue([2])
  const { source, refresh } = fixture(read)
  const off = source.subscribe(vi.fn())
  await flush()
  refresh()
  await flush()
  expect(source.getSnapshot()).toEqual({ records: [1], unavailable: true })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(source.getSnapshot()).toEqual({ records: [2], unavailable: false })
  off()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(read).toHaveBeenCalledTimes(3)
})

it.each(["resolve", "reject"] as const)(
  "ignores a late %s after disposal, including after reconnect",
  async (finish) => {
    vi.useFakeTimers()
    const first = deferred<number[]>()
    const read = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue([2])
    const { source } = fixture(read)
    source.subscribe(vi.fn())()
    const next = vi.fn()
    const off = source.subscribe(next)
    await flush()
    if (finish === "resolve") first.resolve([1])
    else first.reject(new Error("late"))
    await flush()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(source.getSnapshot()).toEqual({ records: [2], unavailable: false })
    expect(next).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledTimes(2)
    off()
  },
)

it("does not schedule a retry when its error notification removes the final observer", async () => {
  vi.useFakeTimers()
  const read = vi.fn(async (): Promise<number[]> => {
    throw new Error("unavailable")
  })
  const { source, refresh } = fixture(read)
  const off = source.subscribe(() => off())
  await flush()
  expect(vi.getTimerCount()).toBe(0)
  refresh()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(read).toHaveBeenCalledOnce()
})

it("does not retain a retry timer when an error observer immediately refreshes", async () => {
  vi.useFakeTimers()
  const read = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue([2])
  const { source, refresh } = fixture(read)
  const off = source.subscribe(() => {
    if (source.getSnapshot().unavailable) refresh()
  })
  await flush()
  expect(source.getSnapshot()).toEqual({ records: [2], unavailable: false })
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(read).toHaveBeenCalledTimes(2)
  off()
})
