import { describe, expect, it } from "vitest"
import { FunnelLatch, milestoneTransitions } from "../src/lib/funnelLatch"

const ORDER = ["started", "done"] as const
type Mark = (typeof ORDER)[number]

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: async (key: string) => map.get(key) ?? null,
    setItem: async (key: string, value: string) => void map.set(key, value),
  }
}

const reach = (reached: Mark) => (reported: Readonly<Record<string, Mark>>) =>
  milestoneTransitions(
    ["run"],
    reported,
    ORDER,
    (id) => ({ id, reached }),
    (_id, mark) => mark,
  )

describe("FunnelLatch", () => {
  it("never lets one copy's older marks undo a later report from another", async () => {
    const storage = memoryStorage()
    const first = new FunnelLatch<Mark>("k", storage, ORDER)
    const second = new FunnelLatch<Mark>("k", storage, ORDER)
    const emitted: string[] = []
    const emit = (events: string[]) => void emitted.push(...events)
    await first.update(reach("started"), emit)
    await second.update(reach("done"), emit)
    await first.update(reach("done"), emit)
    expect(emitted).toEqual(["started", "done"])
  })

  it("emits before it saves, so a save that never lands loses no event", async () => {
    const emitted: string[] = []
    const latch = new FunnelLatch<Mark>("hanging", {
      getItem: async () => null,
      setItem: () => new Promise<void>(() => {}),
    })
    void latch.update(reach("started"), (events) => void emitted.push(...events))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(emitted).toEqual(["started"])
  })

  it("leaves the marks alone when the diff declines", async () => {
    const storage = memoryStorage()
    storage.map.set("k", JSON.stringify({ run: "done" }))
    const latch = new FunnelLatch<Mark>("k", storage)
    await latch.update(
      () => undefined,
      () => {},
    )
    expect(storage.map.get("k")).toBe(JSON.stringify({ run: "done" }))
  })

  it("keeps the page's later mark when its save fails", async () => {
    const storage = memoryStorage()
    let fail = false
    const latch = new FunnelLatch<Mark>(
      "failing",
      {
        getItem: storage.getItem,
        setItem: async (key, value) => {
          if (fail) throw new Error("quota")
          await storage.setItem(key, value)
        },
      },
      ORDER,
    )
    const emitted: string[] = []
    const emit = (events: string[]) => void emitted.push(...events)
    await latch.update(reach("started"), emit)
    fail = true
    await latch.update(reach("done"), emit)
    await latch.update(reach("done"), emit)
    expect(emitted).toEqual(["started", "done"])
  })

  it("lets later reports through while a save never lands", async () => {
    const emitted: string[] = []
    const latch = new FunnelLatch<Mark>(
      "stuck",
      { getItem: async () => null, setItem: () => new Promise<void>(() => {}) },
      ORDER,
    )
    const emit = (events: string[]) => void emitted.push(...events)
    void latch.update(reach("started"), emit)
    void latch.update(reach("done"), emit)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(emitted).toEqual(["started", "done"])
  })
})
