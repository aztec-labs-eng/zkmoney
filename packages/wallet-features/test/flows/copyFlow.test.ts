/** The "Copied" beat: which copy shows, how long on the page's clock, and which copy can fail it. */
import { describe, expect, it } from "vitest"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import { openCopyFlow } from "../../src/flows/copyFlow"

function world() {
  let now = 10_400
  const ticks = memoryStore(Math.floor(now / 1000) * 1000)
  let watching = 0
  /** The page's seconds clock, counting who still listens to it. */
  const seconds: ReadonlyStore<number> = {
    get: ticks.get,
    subscribe(listener) {
      watching++
      const off = ticks.subscribe(listener)
      return () => {
        watching--
        off()
      }
    },
  }
  /** Moves the page's clock on, ticking its seconds as the page does. */
  const pass = (ms: number) => {
    now += ms
    ticks.set(Math.floor(now / 1000) * 1000)
  }
  const writes: ((landed: boolean) => void)[] = []
  const flow = openCopyFlow({
    clock: { now: () => now, seconds },
    write: () => new Promise<boolean>((answer) => writes.push(answer)),
  })
  const shown = new AbortController()
  flow.start(shown.signal)
  /** Begins a copy under `key`; the clipboard answers when the test says. */
  const copy = (key: string) => {
    const done = flow.copy(key, `text for ${key}`)
    const answer = writes.at(-1)!
    return async (landed: boolean) => {
      answer(landed)
      return done
    }
  }
  return { flow, shown, pass, copy, watching: () => watching }
}

describe("the copy flow", () => {
  it("shows a landed copy's key until the first tick at or past 2 s, then lets the clock go", async () => {
    const w = world()
    expect(await w.copy("row-1")(true)).toBe(true)
    expect(w.flow.state.get().copied?.key).toBe("row-1")
    w.pass(2_000)
    expect(w.flow.state.get().copied?.key).toBe("row-1")
    w.pass(600)
    expect(w.flow.state.get().copied).toBeUndefined()
    expect(w.watching()).toBe(0)
  })

  it("ends the beat on the tick at 2 s when the copy lands on a tick", async () => {
    const w = world()
    w.pass(600)
    await w.copy("row-1")(true)
    w.pass(1_900)
    expect(w.flow.state.get().copied?.key).toBe("row-1")
    w.pass(100)
    expect(w.flow.state.get().copied).toBeUndefined()
  })

  it("restarts the beat for a later copy, on one subscription", async () => {
    const w = world()
    await w.copy("row-1")(true)
    w.pass(1_500)
    await w.copy("row-2")(true)
    expect(w.watching()).toBe(1)
    w.pass(1_100)
    expect(w.flow.state.get().copied?.key).toBe("row-2")
    w.pass(1_000)
    expect(w.flow.state.get().copied).toBeUndefined()
  })

  it("fails only on the latest copy's refusal, and any copy that lands clears it", async () => {
    const w = world()
    const earlier = w.copy("one")
    const later = w.copy("one")
    expect(await earlier(false)).toBe(false)
    expect(w.flow.state.get().failed).toBe(false)
    expect(await later(false)).toBe(false)
    expect(w.flow.state.get().failed).toBe(true)
    expect(w.flow.state.get().copied).toBeUndefined()
    const slow = w.copy("one")
    const refused = w.copy("one")
    await refused(false)
    expect(w.flow.state.get().failed).toBe(true)
    await slow(true)
    expect(w.flow.state.get()).toMatchObject({ failed: false, copied: { key: "one" } })
  })

  it("clears a refusal once a new copy begins, before it lands", async () => {
    const w = world()
    await w.copy("one")(false)
    expect(w.flow.state.get().failed).toBe(true)
    w.copy("one")
    expect(w.flow.state.get().failed).toBe(false)
  })

  it("keeps the shown copy when a later one is refused", async () => {
    const w = world()
    await w.copy("row-1")(true)
    await w.copy("row-2")(false)
    expect(w.flow.state.get()).toMatchObject({ failed: true, copied: { key: "row-1" } })
  })

  it("drops the beat when the screen goes, and starts none after", async () => {
    const w = world()
    await w.copy("row-1")(true)
    w.shown.abort()
    expect(w.watching()).toBe(0)
    w.pass(5_000)
    expect(w.flow.state.get().copied?.key).toBe("row-1")
    await w.copy("row-2")(true)
    expect(w.watching()).toBe(0)
  })
})
