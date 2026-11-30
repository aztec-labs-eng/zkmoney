// @vitest-environment node
import { memoryStore } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import {
  openTicketIntroFlow,
  type TicketIntroState,
} from "../../../src/flows/onboarding/ticketIntroFlow"

/** The intro over a page clock the test moves, as the page ticks its seconds. */
function intro({ shows = true, reducedMotion = false } = {}) {
  let now = 10_400
  const seconds = memoryStore(Math.floor(now / 1000) * 1000)
  const pass = async (ms: number) => {
    now += ms
    seconds.set(Math.floor(now / 1000) * 1000)
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  let handedBack = 0
  const flow = openTicketIntroFlow(
    { clock: { now: () => now, seconds: seconds.readonly }, shows },
    () => ({ reducedMotion: () => reducedMotion, handBack: () => void handedBack++ }),
  )
  const screen = new AbortController()
  flow.start(screen.signal)
  const states: TicketIntroState[] = [flow.state.get()]
  flow.state.subscribe(() => states.push(flow.state.get()))
  return { flow, pass, screen, states, handedBack: () => handedBack }
}

describe("the golden ticket's intro", () => {
  it("opens at the first second past 2.8 s from its start, and not before", async () => {
    const { flow, pass } = intro()
    await pass(2_500)
    expect(flow.state.get()).toBe("shown")
    await pass(100)
    expect(flow.state.get()).toBe("shown")
    await pass(1_000)
    expect(flow.state.get()).toBe("leaving")
  })

  it("hands the form back on that second under reduced motion, without leaving", async () => {
    const { pass, states, handedBack } = intro({ reducedMotion: true })
    await pass(3_600)
    expect(states).toEqual(["shown", "gone"])
    expect(handedBack()).toBe(1)
  })

  it("opens early on a tap, and its second then changes nothing", async () => {
    const { flow, pass, states } = intro()
    await pass(1_000)
    flow.open()
    expect(flow.state.get()).toBe("leaving")
    flow.ended()
    await pass(3_000)
    expect(states).toEqual(["shown", "leaving", "gone"])
  })

  it("hands the form back when its leaving ends, and only once", () => {
    const { flow, handedBack } = intro()
    flow.ended()
    expect(flow.state.get()).toBe("shown")
    flow.open()
    flow.ended()
    flow.ended()
    flow.widened()
    expect(flow.state.get()).toBe("gone")
    expect(handedBack()).toBe(1)
  })

  it("hands the form back when the screen widens, while it covers the form", () => {
    const { flow, handedBack } = intro()
    flow.widened()
    expect(flow.state.get()).toBe("gone")
    expect(handedBack()).toBe(1)
  })

  it("lets go of the clock when the screen goes", async () => {
    const { flow, pass, screen } = intro()
    screen.abort()
    await pass(5_000)
    expect(flow.state.get()).toBe("shown")
  })

  it("waits for nothing when it doesn't show", async () => {
    const { flow, pass, handedBack } = intro({ shows: false })
    await pass(5_000)
    flow.open()
    expect(flow.state.get()).toBe("gone")
    expect(handedBack()).toBe(0)
  })
})
