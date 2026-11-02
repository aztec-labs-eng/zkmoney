// @vitest-environment node
// The tag and address lookups over a field's input: each reads once its input settles, a newer
// input drops an older read, and a disabled check reads nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { memoryStore } from "@obsidion/front-core"
import {
  nameLookup,
  type NameInput,
  type NameProbe,
} from "../../../src/features/registration/nameAvailability"
import { pastUserLookup } from "../../../src/features/registration/pastUserProver"

const AVAILABLE: NameProbe = { status: "available", grantValid: false, grantBound: false }
const ADDRESS = `0x${"ab".repeat(20)}`

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function field(input: Partial<NameInput> = {}) {
  const answers = new Map<string, (probe: NameProbe) => void>()
  const probe = vi.fn(
    (tag: string, _grant?: string) =>
      new Promise<NameProbe>((resolve) => answers.set(tag, resolve)),
  )
  const store = memoryStore<NameInput>({ handle: "", enabled: true, ...input })
  const lookup = nameLookup(store.readonly, probe)
  const type = (handle: string) => store.set({ ...store.get(), handle })
  return { store, lookup, probe, answers, type }
}

describe("nameLookup", () => {
  it("probes a typed tag once, after the debounce", async () => {
    const f = field()
    f.type("al")
    f.type("alice")
    await vi.advanceTimersByTimeAsync(349)
    expect(f.probe).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(f.probe.mock.calls).toEqual([["alice", undefined]])
    f.answers.get("alice")!(AVAILABLE)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.lookup.get()).toEqual({ status: "ready", value: AVAILABLE })
  })

  it("lets a newer tag supersede a probe in flight, whose answer is dropped", async () => {
    const f = field({ handle: "alice" })
    await vi.advanceTimersByTimeAsync(350)
    f.type("bob")
    f.answers.get("alice")!(AVAILABLE)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.lookup.get().status).toBe("pending")
    await vi.advanceTimersByTimeAsync(350)
    expect(f.probe.mock.calls.map(([tag]) => tag)).toEqual(["alice", "bob"])
  })

  it("probes nothing while disabled, or for the tag the field already holds", async () => {
    const f = field({ handle: "alice", enabled: false })
    await vi.advanceTimersByTimeAsync(1_000)
    f.store.set({ handle: "bob", enabled: true, held: "bob" })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(f.probe).not.toHaveBeenCalled()
    f.store.set({ ...f.store.get(), held: undefined })
    await vi.advanceTimersByTimeAsync(350)
    expect(f.probe).toHaveBeenCalledTimes(1)
  })

  it("probes again under a grant that arrives with no keystroke", async () => {
    const f = field({ handle: "alice" })
    await vi.advanceTimersByTimeAsync(350)
    f.store.set({ ...f.store.get(), grant: { handle: "alice", token: "t" } })
    await vi.advanceTimersByTimeAsync(350)
    expect(f.probe.mock.calls).toEqual([
      ["alice", undefined],
      ["alice", "t"],
    ])
  })
})

describe("pastUserLookup", () => {
  it("looks an address up after the debounce, and a retry looks it up again", async () => {
    const lookup = vi.fn(async () => true)
    const read = pastUserLookup(memoryStore(ADDRESS).readonly, lookup)
    await vi.advanceTimersByTimeAsync(350)
    expect(read.get()).toEqual({ status: "ready", value: true })
    lookup.mockRejectedValueOnce(new Error("down"))
    read.retry()
    await vi.advanceTimersByTimeAsync(350)
    expect(read.get().status).toBe("failed")
    expect(lookup).toHaveBeenCalledTimes(2)
  })
})
