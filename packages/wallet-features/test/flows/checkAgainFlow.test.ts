/** The "Check again" pill's beat: the least spin, the wait for the read, and "Checked" after. */
import { describe, expect, it } from "vitest"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import { openCheckAgainFlow } from "../../src/flows/checkAgainFlow"

function world(start = 10_000) {
  let now = start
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
  const inputs = { checking: false }
  const flow = openCheckAgainFlow({ clock: { now: () => now, seconds } }, () => inputs)
  const shown = new AbortController()
  flow.start(shown.signal)
  const phase = () => flow.state.get().phase
  /** Moves the page's clock on, ticking its seconds as the page does. */
  const pass = (ms: number) => {
    now += ms
    ticks.set(Math.floor(now / 1000) * 1000)
  }
  /** The ms until the phase leaves `from`, in 100 ms steps. */
  const lasts = (from: string) => {
    let ms = 0
    while (phase() === from && ms < 10_000) {
      pass(100)
      ms += 100
    }
    return ms
  }
  return { flow, shown, inputs, phase, pass, lasts, watching: () => watching }
}

describe("the check again flow", () => {
  it.each([
    { pressedAt: 10_000, spins: 1_000 },
    { pressedAt: 10_300, spins: 700 },
    { pressedAt: 10_400, spins: 1_600 },
    { pressedAt: 10_900, spins: 1_100 },
  ])(
    "spins until the first tick at or past 700 ms, then shows checked for 2 s ($pressedAt)",
    ({ pressedAt, spins }) => {
      const w = world(pressedAt)
      w.flow.press()
      expect(w.lasts("spinning")).toBe(spins)
      expect(w.phase()).toBe("checked")
      expect(w.lasts("checked")).toBe(2_000)
      expect(w.phase()).toBe("idle")
      expect(w.watching()).toBe(0)
    },
  )

  it("spins while the read is out, and shows checked on the first tick after it is back", () => {
    const w = world()
    w.inputs.checking = true
    w.flow.press()
    w.pass(2_500)
    expect(w.phase()).toBe("spinning")
    w.inputs.checking = false
    w.pass(400)
    expect(w.phase()).toBe("spinning")
    w.pass(100)
    expect(w.phase()).toBe("checked")
  })

  it("starts over on a press while it shows checked", () => {
    const w = world()
    w.flow.press()
    w.pass(1_000)
    expect(w.phase()).toBe("checked")
    w.flow.press()
    expect(w.phase()).toBe("spinning")
    expect(w.watching()).toBe(1)
    expect(w.lasts("spinning")).toBe(1_000)
  })

  it("drops the beat when the screen goes, and starts none after", () => {
    const w = world()
    w.flow.press()
    w.shown.abort()
    expect(w.watching()).toBe(0)
    w.pass(5_000)
    expect(w.phase()).toBe("spinning")
    w.flow.press()
    expect(w.watching()).toBe(0)
  })
})
