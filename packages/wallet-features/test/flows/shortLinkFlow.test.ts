// @vitest-environment node
/** A short link's screen over its fragment's Query, on a page whose polls wait for a wake. */
import { createPace } from "@obsidion/core/cadence"
import { memoryStore, queries } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { openShortLinkFlow } from "../../src/flows/shortLinkFlow"

const SEED = Uint8Array.from({ length: 16 }, (_, i) => i)
const REFUSED = new Error("a class this wallet can't read")

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A screen whose each `find` is held until the test answers or fails it. */
function screen() {
  const pace = createPace({ signalled: true })
  const page = {
    query: queries({ pace, visible: memoryStore(true).readonly, now: () => Date.now() }),
  }
  const finds: { answer(fragment: string | undefined): void; fail(error: unknown): void }[] = []
  const find = () =>
    new Promise<string | undefined>((resolve, reject) =>
      finds.push({ answer: resolve, fail: reject }),
    )
  const opened: string[] = []
  const flow = openShortLinkFlow(
    { page, seed: SEED, needs: {}, find, refusal: (e) => (e === REFUSED ? "refused" : undefined) },
    () => ({ open: (fragment) => void opened.push(fragment) }),
  )
  return { pace, finds, opened, flow }
}

describe("a short link's screen", () => {
  it("reads the link again on the page's pace until it lands, and opens it once", async () => {
    const { pace, finds, opened, flow } = screen()
    const replayed = new AbortController()
    flow.start(replayed.signal)
    replayed.abort()
    flow.start(new AbortController().signal)
    expect(finds).toHaveLength(1)
    expect(flow.unpublished.get()).toBe(false)
    finds[0].answer(undefined)
    await settle()
    expect(opened).toEqual([])
    expect(flow.unpublished.get()).toBe(true)
    pace.wake()
    await settle()
    finds[1].answer("full")
    await settle()
    pace.wake()
    await settle()
    expect(opened).toEqual(["full"])
    expect(finds).toHaveLength(2)
  })

  it("reads again after a failure, and ends on a refusal, keeping its words", async () => {
    const { pace, finds, opened, flow } = screen()
    flow.start(new AbortController().signal)
    finds[0].fail(new Error("node down"))
    await settle()
    expect(flow.refused.get()).toBeUndefined()
    pace.wake()
    await settle()
    finds[1].fail(REFUSED)
    await settle()
    expect(flow.refused.get()).toBe("refused")
    pace.wake()
    flow.start(new AbortController().signal)
    await settle()
    expect(finds).toHaveLength(2)
    expect(opened).toEqual([])
  })

  it("stops reading when the screen goes, and opens nothing that lands after", async () => {
    const { pace, finds, opened, flow } = screen()
    const shown = new AbortController()
    flow.start(shown.signal)
    shown.abort()
    finds[0].answer("full")
    await settle()
    pace.wake()
    await settle()
    expect(opened).toEqual([])
    expect(finds).toHaveLength(1)
  })
})
