// @vitest-environment node
// The name check's flow, as `useScreenFlow` runs it: a typed tag is probed once after the debounce,
// a newer tag drops an older probe, and the screen leaving drops the one in flight.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { openNameCheck, type NameProbe } from "../../../src/features/registration/nameAvailability"
import { openPastUserLookup } from "../../../src/features/registration/VerifyPastUserModal/pastUserLookup"

const AVAILABLE: NameProbe = { status: "available", grantValid: false, grantBound: false }
const ADDRESS = `0x${"ab".repeat(20)}`

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function nameCheck(handle = "") {
  const answers = new Map<string, (probe: NameProbe) => void>()
  const probe = vi.fn(
    (tag: string) => new Promise<NameProbe>((resolve) => answers.set(tag, resolve)),
  )
  const flow = openNameCheck(() => ({ handle }), probe)
  const ended = new AbortController()
  flow.start(ended.signal)
  return { flow, probe, answers, ended }
}

describe("openNameCheck", () => {
  it("probes a typed tag once, after the debounce", async () => {
    const { flow, probe, answers } = nameCheck()
    flow.typed("alice")
    flow.typed("alice")
    expect(flow.state.get()).toMatchObject({ handle: "alice", checking: true })
    await vi.advanceTimersByTimeAsync(400)
    expect(probe).toHaveBeenCalledTimes(1)
    answers.get("alice")!(AVAILABLE)
    await vi.advanceTimersByTimeAsync(0)
    expect(flow.state.get()).toMatchObject({
      handle: "alice",
      status: "available",
      checking: false,
    })
  })

  it("lets a newer tag supersede a probe in flight, whose answer is dropped", async () => {
    const { flow, probe, answers } = nameCheck()
    flow.typed("alice")
    await vi.advanceTimersByTimeAsync(400)
    flow.typed("bob")
    answers.get("alice")!(AVAILABLE)
    await vi.advanceTimersByTimeAsync(0)
    expect(flow.state.get()).toMatchObject({ handle: "bob", checking: true })
    await vi.advanceTimersByTimeAsync(400)
    expect(probe.mock.calls.map(([tag]) => tag)).toEqual(["alice", "bob"])
  })

  it("probes the tag it opened on, and leaving drops the probe it waits on", async () => {
    const { flow, probe, ended } = nameCheck("carol")
    expect(flow.state.get()).toMatchObject({ handle: "carol", checking: true })
    ended.abort()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(probe).not.toHaveBeenCalled()
  })
})

describe("openPastUserLookup", () => {
  it("looks an address up after the debounce, and a retry looks it up again", async () => {
    const lookup = vi.fn(async () => true)
    const flow = openPastUserLookup(() => ({ address: ADDRESS }), lookup)
    flow.start(new AbortController().signal)
    expect(flow.state.get()).toEqual({ address: ADDRESS, kind: "loading" })
    await vi.advanceTimersByTimeAsync(400)
    expect(flow.state.get()).toEqual({ address: ADDRESS, kind: "found" })
    lookup.mockRejectedValueOnce(new Error("down"))
    flow.retry()
    await vi.advanceTimersByTimeAsync(400)
    expect(flow.state.get()).toEqual({ address: ADDRESS, kind: "error" })
    expect(lookup).toHaveBeenCalledTimes(2)
  })
})
