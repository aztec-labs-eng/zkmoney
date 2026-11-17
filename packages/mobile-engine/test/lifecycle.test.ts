import { createPace } from "@obsidion/core/cadence"
import { afterEach, describe, expect, it, vi } from "vitest"
import { memoryStore } from "@obsidion/front-core"
import { createLifecycle } from "../src/app/lifecycle"

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("app lifecycle", () => {
  it("wakes every poll when the app returns from the background, and not before", async () => {
    vi.useFakeTimers()
    const pace = createPace()
    const lifecycle = createLifecycle(pace)
    let polls = 0
    const stop = pace.every(60_000, () => polls++)
    lifecycle.hear("foreground")
    await vi.advanceTimersByTimeAsync(0)
    expect(polls).toBe(0)
    lifecycle.hear("background")
    expect(lifecycle.visible.get()).toBe(false)
    lifecycle.hear("foreground")
    await vi.advanceTimersByTimeAsync(0)
    expect(polls).toBe(1)
    stop()
  })

  it("holds background time once while an operation keeps the page, alongside work that overlaps it", async () => {
    const holds: boolean[] = []
    const lifecycle = createLifecycle(createPace(), (held) => holds.push(held))
    const keep = memoryStore(false)
    const stop = lifecycle.holdWhile(keep.readonly)
    expect(holds).toEqual([])
    keep.set(true)
    expect(holds).toEqual([true])

    let finish!: () => void
    const work = lifecycle.backgroundWork("send", () => new Promise<void>((r) => (finish = r)))
    keep.set(false)
    expect(holds).toEqual([true])
    finish()
    await work
    expect(holds).toEqual([true, false])
    expect(lifecycle.busy.get()).toBeUndefined()

    keep.set(true)
    expect(holds).toEqual([true, false, true])
    stop()
    expect(holds).toEqual([true, false, true, false])
    keep.set(false)
    keep.set(true)
    expect(holds).toEqual([true, false, true, false])
  })

  it("holds background time once for work that overlaps, and marks only what ran when it expired", async () => {
    const holds: boolean[] = []
    const lifecycle = createLifecycle(createPace(), (held) => holds.push(held))
    let endSend!: () => void
    let sendExpired!: AbortSignal
    const send = lifecycle.backgroundWork("send", (expired) => {
      sendExpired = expired
      return new Promise<void>((resolve) => (endSend = resolve))
    })
    lifecycle.hear("expired")
    let endLink!: () => void
    const link = lifecycle.backgroundWork(
      "createPaylink",
      () => new Promise<void>((resolve) => (endLink = resolve)),
    )
    expect(sendExpired.aborted).toBe(true)
    expect(lifecycle.busy.get()).toEqual({ work: ["send", "createPaylink"], interrupted: true })
    endSend()
    await send
    expect(lifecycle.busy.get()).toEqual({ work: ["createPaylink"] })
    endLink()
    await link
    expect(lifecycle.busy.get()).toBeUndefined()
    expect(holds).toEqual([true, false])
  })

  it.each([
    { held: true, when: "starts" },
    { held: false, when: "ends" },
  ])("keeps the work's outcome when telling the app that it $when throws", async ({ held }) => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const lifecycle = createLifecycle(createPace(), (told) => {
      if (told === held) throw new Error("the app's handler is gone")
    })
    let during: unknown
    const sent = await lifecycle.backgroundWork("send", () => {
      during = lifecycle.busy.get()
      return Promise.resolve("sent")
    })
    expect(sent).toBe("sent")
    expect(during).toEqual({ work: ["send"] })
    expect(lifecycle.busy.get()).toBeUndefined()
  })
})
