import { createPace } from "@obsidion/core/cadence"
import { afterEach, describe, expect, it, vi } from "vitest"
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

  it("stays until the last work ends, on every trip out of the app", async () => {
    const lifecycle = createLifecycle(createPace())
    const ends: (() => void)[] = []
    const work = (reason: "send" | "depositAddress") =>
      void lifecycle.backgroundWork(reason, () => new Promise<void>((end) => ends.push(end)))
    let stays = 0
    const stay = async () => {
      stays++
      await lifecycle.stay()
      stays--
    }
    const settle = () => new Promise((resolve) => setTimeout(resolve))
    void stay()
    await settle()
    expect(stays).toBe(0)
    work("send")
    work("depositAddress")
    void stay()
    ends[1]!()
    await settle()
    void stay()
    await settle()
    expect(stays).toBe(2)
    ends[0]!()
    await settle()
    expect(stays).toBe(0)
  })

  it.each(["send", "depositAddress", "shareRequestLink"] as const)(
    "stays while only %s runs, also on a trip after its time ran out",
    async (reason) => {
      const lifecycle = createLifecycle(createPace())
      let end!: () => void
      const work = lifecycle.backgroundWork(
        reason,
        () => new Promise<void>((resolve) => (end = resolve)),
      )
      let stays = 0
      const stay = async () => {
        stays++
        await lifecycle.stay()
        stays--
      }
      const settle = () => new Promise((resolve) => setTimeout(resolve))
      void stay()
      lifecycle.hear("expired")
      void stay()
      await settle()
      expect(stays).toBe(2)
      end()
      await work
      await settle()
      expect(stays).toBe(0)
    },
  )

  it.each(["depositAddress", "shareRequestLink"] as const)(
    "says no payment paused when only %s ran as the time ended",
    async (work) => {
      const lifecycle = createLifecycle(createPace())
      let end!: () => void
      const done = lifecycle.backgroundWork(
        work,
        () => new Promise<void>((resolve) => (end = resolve)),
      )
      lifecycle.hear("expired")
      const send = lifecycle.backgroundWork("send", () => done)
      expect(lifecycle.busy.get()).toEqual({ work: [work, "send"] })
      lifecycle.hear("expired")
      expect(lifecycle.busy.get()).toEqual({ work: [work, "send"], interrupted: true })
      end()
      await send
    },
  )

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
