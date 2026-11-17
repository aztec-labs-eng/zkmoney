// @vitest-environment node
/** A short link's lookup polls its resolve until it answers, is refused, gives up, or loses its last reader. */
import { createPace } from "@obsidion/core/cadence"
import { describe, expect, it, vi } from "vitest"
import {
  SHORT_LINK_GIVE_UP_MS,
  SHORT_LINK_RETRY_MS,
  shortLinkLookup,
} from "../../src/engine/shortLinkLookup"
import { fakeClock, flush } from "./taskTable"

const FRAGMENT = "full-link-fragment"
const REFUSAL = new Error("made with another version")
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/** A lookup over answers the test queues; an empty queue answers "not on chain yet". */
function looking(refused?: (error: unknown) => boolean) {
  const answers: (() => Promise<string | undefined>)[] = []
  let calls = 0
  const lookup = shortLinkLookup(
    { pace: createPace(), now: () => Date.now() },
    () => {
      calls++
      return answers.shift()?.() ?? Promise.resolve(undefined)
    },
    refused,
  )
  return { lookup, answers, calls: () => calls }
}

describe("shortLinkLookup", () => {
  fakeClock()

  it("resolves after two misses, a failed read among them, and asks no more", async () => {
    const { lookup, answers, calls } = looking()
    answers.push(
      async () => undefined,
      async () => {
        throw new Error("node down")
      },
      async () => FRAGMENT,
    )
    lookup.subscribe(() => {})
    await flush()
    expect(lookup.get()).toEqual({ status: "looking" })
    await wait(SHORT_LINK_RETRY_MS)
    expect(calls()).toBe(2)
    expect(lookup.get()).toEqual({ status: "looking" })
    await wait(SHORT_LINK_RETRY_MS)
    expect(lookup.get()).toEqual({ status: "found", fragment: FRAGMENT })
    await wait(10 * SHORT_LINK_RETRY_MS)
    expect(calls()).toBe(3)
  })

  it("stops on a refusal", async () => {
    const refusal = new Error("made with another version")
    const { lookup, answers, calls } = looking((e) => e === refusal)
    answers.push(async () => {
      throw refusal
    })
    lookup.subscribe(() => {})
    await flush()
    expect(lookup.get()).toEqual({ status: "refused", error: refusal })
    await wait(10 * SHORT_LINK_RETRY_MS)
    expect(calls()).toBe(1)
  })

  it.each([
    ["found", async () => FRAGMENT],
    [
      "refused",
      async () => {
        throw REFUSAL
      },
    ],
  ] as const)("leaves a %s lookup alone on a retry", async (status, answer) => {
    const { lookup, answers, calls } = looking((e) => e === REFUSAL)
    answers.push(answer)
    lookup.subscribe(() => {})
    await flush()
    const outcome = lookup.get()
    expect(outcome.status).toBe(status)
    lookup.retry()
    await wait(10 * SHORT_LINK_RETRY_MS)
    expect(lookup.get()).toBe(outcome)
    expect(calls()).toBe(1)
  })

  it("gives up at the cap, and a retry looks again from the start", async () => {
    const { lookup, answers, calls } = looking()
    lookup.subscribe(() => {})
    await wait(SHORT_LINK_GIVE_UP_MS - 1)
    expect(lookup.get()).toEqual({ status: "looking" })
    await wait(1)
    expect(lookup.get()).toEqual({ status: "notFound" })
    const asked = calls()
    expect(asked).toBe(SHORT_LINK_GIVE_UP_MS / SHORT_LINK_RETRY_MS + 1)
    await wait(10 * SHORT_LINK_RETRY_MS)
    expect(calls()).toBe(asked)
    answers.push(async () => FRAGMENT)
    lookup.retry()
    await flush()
    expect(lookup.get()).toEqual({ status: "found", fragment: FRAGMENT })
  })

  it("stops when its last reader leaves, drops the answer then in flight, and resumes on the next", async () => {
    const { lookup, answers, calls } = looking()
    let land!: (fragment: string) => void
    answers.push(() => new Promise((resolve) => (land = resolve)))
    const off = lookup.subscribe(() => {})
    await flush()
    off()
    land(FRAGMENT)
    await wait(10 * SHORT_LINK_RETRY_MS)
    expect(calls()).toBe(1)
    expect(lookup.get()).toEqual({ status: "looking" })
    answers.push(async () => FRAGMENT)
    lookup.subscribe(() => {})
    await flush()
    expect(lookup.get()).toEqual({ status: "found", fragment: FRAGMENT })
  })
})
