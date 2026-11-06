// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createCatchUp } from "../../src/engine/catchUp"
import { openDatabase } from "../../src/engine/database"
import { heldPoll } from "../../src/engine/heldPoll"
import { createMilestones } from "../../src/engine/milestones"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { startRuntime, type Runtime } from "../../src/engine/runtime"
import { memoryStore } from "../../src/engine/store"
import { fakeClock, flush } from "./taskTable"

type Q = { id: string }

describe("heldPoll", () => {
  fakeClock()
  let runtime: Runtime | undefined
  afterEach(() => runtime?.stop())
  const visible = memoryStore(true)
  const open = (read: (q: Q) => Promise<string>) => {
    visible.set(true)
    const poll = heldPoll<Q, string, string>("poll", { key: (q) => q.id, every: 1_000, read })
    runtime = startRuntime([poll.task], {
      db: openDatabase(memoryBackend()),
      milestones: createMilestones({ catchUp: createCatchUp() }),
      visible: visible.readonly,
      pace: createPace(),
    })
    return poll
  }

  it("reads only while a view reads it, on its cadence, and clears once none does", async () => {
    const reads: string[] = []
    const poll = open(async (q) => (reads.push(q.id), `${q.id}:${reads.length}`))
    const answer = poll.read({ id: "a" })
    await flush()
    expect(reads).toEqual([])

    const off = answer.subscribe(() => {})
    await flush()
    expect(answer.get()).toEqual({ key: "a", value: "a:1" })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reads).toEqual(["a", "a"])

    off()
    await flush()
    expect(answer.get()).toBeUndefined()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(reads).toEqual(["a", "a"])
  })

  it("reads a new key at once and drops the late answer for the old one", async () => {
    const pending = new Map<string, (v: string) => void>()
    const poll = open((q) => new Promise((resolve) => pending.set(q.id, resolve)))
    const offA = poll.read({ id: "a" }).subscribe(() => {})
    await flush()
    const b = poll.read({ id: "b" })
    const offB = b.subscribe(() => {})
    offA()
    await flush()
    expect([...pending.keys()]).toEqual(["a", "b"])

    pending.get("a")!("late")
    await flush()
    expect(poll.latest.get()).toBeUndefined()
    pending.get("b")!("fresh")
    await flush()
    expect(b.get()).toEqual({ key: "b", value: "fresh" })
    offB()
  })

  it("keeps the last answer for a view that swaps its read for a new key", async () => {
    const poll = open(async (q) => q.id)
    const offA = poll.read({ id: "a" }).subscribe(() => {})
    await flush()
    offA()
    const offB = poll.read({ id: "b" }).subscribe(() => {})
    expect(poll.latest.get()).toEqual({ key: "a", value: "a" })
    await flush()
    expect(poll.latest.get()).toEqual({ key: "b", value: "b" })
    offB()
  })

  it("shares one poll between readers of a key, and returns to it when a newer key goes", async () => {
    const reads: string[] = []
    const poll = open(async (q) => (reads.push(q.id), q.id))
    const off1 = poll.read({ id: "a" }).subscribe(() => {})
    const off2 = poll.read({ id: "a" }).subscribe(() => {})
    await flush()
    expect(reads).toEqual(["a"])

    const offB = poll.read({ id: "b" }).subscribe(() => {})
    await flush()
    offB()
    await flush()
    expect(reads).toEqual(["a", "b", "a"])

    off1()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reads).toEqual(["a", "b", "a", "a"])
    off2()
  })

  it("drops a key's store once no view reads it, and shares it while one does", async () => {
    const poll = open(async (q) => q.id)
    const a = poll.read({ id: "a" })
    const offA1 = a.subscribe(() => {})
    const offA2 = poll.read({ id: "a" }).subscribe(() => {})
    offA1()
    await flush()
    expect(poll.read({ id: "a" })).toBe(a)

    const offB = poll.read({ id: "b" }).subscribe(() => {})
    offA2()
    await flush()
    expect(poll.read({ id: "a" })).not.toBe(a)
    offB()
  })

  it("refresh reads again at once, and the read it drops never lands", async () => {
    const pending: ((value: string) => void)[] = []
    const poll = open(() => new Promise((resolve) => pending.push(resolve)))
    const answer = poll.read({ id: "a" })
    const off = answer.subscribe(() => {})
    await flush()
    poll.refresh()
    await flush()
    expect(pending).toHaveLength(2)

    pending[0]!("old")
    await flush()
    expect(answer.get()).toBeUndefined()
    pending[1]!("new")
    await flush()
    expect(answer.get()).toEqual({ key: "a", value: "new" })
    off()
  })

  it("keeps the key's last value through a failed read, and marks it failed", async () => {
    let fail = false
    const poll = open(async () => {
      if (fail) throw new Error("rpc down")
      return "v"
    })
    const answer = poll.read({ id: "a" })
    const off = answer.subscribe(() => {})
    await flush()
    fail = true
    await vi.advanceTimersByTimeAsync(1_000)
    expect(answer.get()).toEqual({ key: "a", value: "v", failed: true })
    off()
  })

  it("does not read while the page is hidden, and reads at once when it shows", async () => {
    const reads: string[] = []
    const poll = open(async (q) => (reads.push(q.id), q.id))
    const off = poll.read({ id: "a" }).subscribe(() => {})
    await flush()
    visible.set(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(reads).toEqual(["a"])
    visible.set(true)
    await flush()
    expect(reads).toEqual(["a", "a"])
    off()
  })
})
