// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import {
  fixed,
  keyedResource,
  readyValue,
  resource,
  valueOf,
  type Resource,
} from "../../src/engine/resource"
import { fakeClock, flush, later } from "./taskTable"

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)))
  return { promise, resolve, reject }
}
const status = (r: Resource<unknown>) => r.get().status

describe("resource", () => {
  fakeClock()

  it("builds once its inputs are ready, however late they arrive", async () => {
    const a = later<number>("a")
    const sum = resource("sum", { from: [a.resource], backoff: "manual" }, async ([n]) => n + 1)
    await flush()
    expect(status(sum)).toBe("pending")
    a.ready(1)
    await flush()
    expect(valueOf(sum)).toBe(2)
  })

  it("rebuilds when an input's value changes, aborting the build in flight and releasing the value", async () => {
    const a = later<number>("a")
    const builds: { n: number; signal: AbortSignal; done: ReturnType<typeof deferred<number>> }[] =
      []
    const r = resource("r", { from: [a.resource], backoff: "manual" }, ([n], { signal }) => {
      const done = deferred<number>()
      builds.push({ n, signal, done })
      return done.promise
    })
    a.ready(1)
    await flush()
    builds[0].done.resolve(10)
    await flush()
    expect(valueOf(r)).toBe(10)

    a.ready(2)
    expect(builds[0].signal.aborted).toBe(true)
    expect(status(r)).toBe("pending")
    a.ready(3)
    expect(builds[1].signal.aborted).toBe(true)
    builds[1].done.resolve(20) // late: dropped
    builds[2].done.resolve(30)
    await flush()
    expect(valueOf(r)).toBe(30)
  })

  it("retries a failed build with a doubling backoff, capped", async () => {
    let fails = 3
    const build = vi.fn(async () => {
      if (fails-- > 0) throw new Error("down")
      return "up"
    })
    const r = resource("r", { from: [], backoff: { baseMs: 1_000, maxMs: 1_500 } }, build)
    await flush()
    expect(r.get()).toMatchObject({ status: "failed", retryAt: Date.now() + 1_000 })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(build).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_499)
    expect(build).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(build).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(valueOf(r)).toBe("up")
  })

  it("waits for `retry` after a failure when manual", async () => {
    let fail = true
    const r = resource("r", { from: [], backoff: "manual" }, async () => {
      if (fail) throw new Error("cancelled")
      return 1
    })
    await flush()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(status(r)).toBe("failed")
    fail = false
    r.retry()
    await flush()
    expect(valueOf(r)).toBe(1)
  })

  it("builds a lazy resource and its lazy inputs only once started", async () => {
    const inner = vi.fn(async () => 1)
    const a = resource("a", { from: [], lazy: true, backoff: "manual" }, inner)
    const b = resource("b", { from: [a], lazy: true, backoff: "manual" }, async ([n]) => n + 1)
    await flush()
    expect(inner).not.toHaveBeenCalled()
    b.start()
    await flush()
    expect(valueOf(b)).toBe(2)
  })

  it("stays pending on an undefined build until `changes` fires", async () => {
    let fire = () => {}
    const built: { value?: number } = {}
    const r = resource(
      "r",
      { from: [], backoff: "manual", changes: (onChange) => ((fire = onChange), () => {}) },
      async () => built.value,
    )
    await flush()
    expect(status(r)).toBe("pending")
    built.value = 7
    fire()
    await flush()
    expect(valueOf(r)).toBe(7)
  })

  it("hears a lazy resource's `changes` only once started, until it closes", () => {
    const off = vi.fn()
    const changes = vi.fn(() => off)
    const r = resource("r", { from: [], lazy: true, backoff: "manual", changes }, async () => 1)
    expect(changes).not.toHaveBeenCalled()
    r.start()
    expect(changes).toHaveBeenCalledTimes(1)
    r.close()
    expect(off).toHaveBeenCalledTimes(1)
  })

  it("follows another resource for the value's life", async () => {
    const signer = later<string>("signer")
    const seen: (string | undefined)[] = []
    const a = later<number>("a")
    const r = resource("r", { from: [a.resource], backoff: "manual" }, async ([n], { follow }) => {
      follow(signer.resource, (s) => seen.push(s))
      return n
    })
    a.ready(1)
    await flush()
    signer.ready("s1")
    await flush()
    a.ready(2)
    await flush()
    expect(seen).toEqual([undefined, "s1", undefined, "s1"])
    r.close()
    expect(seen.at(-1)).toBeUndefined()
  })

  it("closes: aborts the build, releases the value and builds nothing more", async () => {
    const a = later<number>("a")
    const build = vi.fn(async ([n]: readonly [number]) => n)
    const r = resource("r", { from: [a.resource], backoff: "manual" }, build)
    a.ready(1)
    await flush()
    r.close()
    expect(status(r)).toBe("pending")
    a.ready(2)
    await flush()
    expect(build).toHaveBeenCalledTimes(1)
  })

  it("is ready from the start when fixed", () => {
    expect(valueOf(fixed("wallet", 5))).toBe(5)
  })

  it("waits for a lazy resource's value, and lets go once the signal aborts", async () => {
    const a = later<number>("a")
    const r = resource("r", { from: [a.resource], lazy: true, backoff: "manual" }, async ([n]) => n)
    const ready = readyValue(r)
    const aborts = new AbortController()
    const abandoned = readyValue(r, aborts.signal)
    aborts.abort()
    await expect(abandoned).rejects.toMatchObject({ code: "aborted" })
    a.ready(3)
    await expect(ready).resolves.toBe(3)
  })

  it("builds a failed onStart resource again on its next start, never on its own", async () => {
    let fail = true
    const r = resource("r", { from: [], lazy: true, retry: "onStart" }, async () => {
      if (fail) throw new Error("down")
      return 1
    })
    await expect(readyValue(r)).rejects.toThrow("down")
    fail = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(status(r)).toBe("failed")
    await expect(readyValue(r)).resolves.toBe(1)
  })

  it("builds a value older than `keep` again on its next start", async () => {
    let n = 0
    const r = resource(
      "r",
      { from: [], lazy: true, retry: "onStart", keep: 1_000 },
      async () => ++n,
    )
    expect(await readyValue(r)).toBe(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(await readyValue(r)).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(valueOf(r)).toBe(1)
    expect(await readyValue(r)).toBe(2)
  })

  it("keeps a value past `keep` readable while its next read runs, shared, then takes the new one", async () => {
    const reads = [deferred<number>(), deferred<number>()]
    let n = 0
    const r = resource(
      "r",
      { from: [], lazy: true, retry: "onStart", keep: 0 },
      () => reads[n++]!.promise,
    )
    r.start()
    reads[0]!.resolve(1)
    await flush()
    const fresh = readyValue(r)
    expect(r.get()).toEqual({ status: "ready", value: 1, refreshing: true })
    r.start()
    expect(n).toBe(2)
    reads[1]!.resolve(2)
    expect(await fresh).toBe(2)
    expect(r.get()).toEqual({ status: "ready", value: 2 })
  })

  it("drops to pending when a read past `keep` resolves undefined", async () => {
    let n = 0
    const r = resource("r", { from: [], lazy: true, retry: "onStart", keep: 0 }, async () =>
      n++ === 0 ? 1 : undefined,
    )
    expect(await readyValue(r)).toBe(1)
    r.start()
    await flush()
    expect(status(r)).toBe("pending")
  })

  it("fails when a read past `keep` rejects, and `readyValue` rejects with its error", async () => {
    const next = deferred<number>()
    let n = 0
    const r = resource("r", { from: [], lazy: true, retry: "onStart", keep: 0 }, async () =>
      n++ === 0 ? 1 : next.promise,
    )
    expect(await readyValue(r)).toBe(1)
    const fresh = readyValue(r)
    next.reject(new Error("down"))
    await expect(fresh).rejects.toThrow("down")
    expect(status(r)).toBe("failed")
  })

  it("drops a value to pending on `retry()` during its read past `keep`, ignoring that read", async () => {
    const reads = [deferred<number>(), deferred<number>(), deferred<number>()]
    let n = 0
    const r = resource(
      "r",
      { from: [], lazy: true, retry: "onStart", keep: 0 },
      () => reads[n++]!.promise,
    )
    r.start()
    reads[0]!.resolve(1)
    await flush()
    r.start()
    r.retry()
    expect(status(r)).toBe("pending")
    reads[1]!.resolve(2)
    await flush()
    expect(status(r)).toBe("pending")
    reads[2]!.resolve(3)
    await flush()
    expect(r.get()).toEqual({ status: "ready", value: 3 })
  })

  it("drops a value to pending on an input change during its read past `keep`, ignoring that read", async () => {
    const a = later<number>("a")
    const reads = [deferred<number>(), deferred<number>(), deferred<number>()]
    let n = 0
    const r = resource(
      "r",
      { from: [a.resource], backoff: "manual", keep: 0 },
      () => reads[n++]!.promise,
    )
    a.ready(1)
    reads[0]!.resolve(10)
    await flush()
    r.start()
    a.ready(2)
    expect(status(r)).toBe("pending")
    reads[1]!.resolve(20)
    await flush()
    expect(status(r)).toBe("pending")
    reads[2]!.resolve(30)
    await flush()
    expect(r.get()).toEqual({ status: "ready", value: 30 })
  })

  it("shows a reader its value throughout a read that a second reader starts past `keep`", async () => {
    const next = deferred<number>()
    let n = 0
    const r = resource("r", { from: [], lazy: true, retry: "onStart", keep: 1_000 }, async () =>
      n++ === 0 ? 1 : next.promise,
    )
    expect(await readyValue(r)).toBe(1)
    const seen: (number | undefined)[] = []
    r.subscribe(() => seen.push(valueOf(r)))
    await vi.advanceTimersByTimeAsync(1_000)
    r.start()
    next.resolve(2)
    await flush()
    expect(seen).toEqual([1, 2])
  })

  it("shares a build that outlasts `keep` with every start while it runs", async () => {
    const slow = deferred<string>()
    const builds: string[] = []
    const r = resource("r", { from: [], lazy: true, retry: "onStart", keep: 1_000 }, () => {
      builds.push("build")
      return slow.promise
    })
    const first = readyValue(r)
    await vi.advanceTimersByTimeAsync(5_000)
    const second = readyValue(r)
    slow.resolve("read")
    expect(await Promise.all([first, second])).toEqual(["read", "read"])
    expect(builds).toEqual(["build"])
  })

  it("keeps one keyed resource per key, an address in any case by default", async () => {
    const reads = keyedResource("balance", async (address: string) => address.length)
    const read = reads("0xAbC")
    expect(reads("0xabc")).toBe(read)
    expect(reads("0xdef")).not.toBe(read)
    expect(await readyValue(read)).toBe(5)
  })
})
