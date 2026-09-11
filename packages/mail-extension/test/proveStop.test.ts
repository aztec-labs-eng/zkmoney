/**
 * A proof asked for again while the document is proving that same message: the run in hand is the
 * one being replaced, so the keeper ends it, and only it.
 */

import { beforeEach, describe, expect, it } from "vitest"

import { stopRun } from "../src/background/proveQueue"
import { PROVE_CHANNEL, type ProveRequest } from "../src/prove/offscreen/protocol"
import { startProvingQueue } from "../src/prove/queue/runner"
import { proofLine } from "../src/prove/queue/watch"
import type { ProofJob } from "../src/prove/queue/store"

type Listener = (message: unknown, sender: unknown, respond: (reply: unknown) => void) => boolean

function installFakeChrome(answer: (message: ProveRequest) => unknown) {
  const closed: number[] = []
  let listener: Listener | null = null
  const held = new Map<string, unknown>()
  globalThis.chrome = {
    storage: {
      local: {
        get: async (keys: string | string[]) =>
          Object.fromEntries(
            (Array.isArray(keys) ? keys : [keys])
              .filter((k) => held.has(k))
              .map((k) => [k, held.get(k)]),
          ),
        set: async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) held.set(k, v)
        },
      },
    },
    offscreen: {
      closeDocument: async () => {
        closed.push(Date.now())
      },
    },
    runtime: {
      onMessage: {
        addListener: (fn: Listener) => {
          listener = fn
        },
      },
      sendMessage: async (message: ProveRequest) => answer(message),
    },
  } as unknown as typeof chrome
  return { closed, held, document: () => listener }
}

const queued = (overrides: Partial<ProofJob>): ProofJob => ({
  id: "m1",
  status: "queued",
  bytes: 3,
  bodyHash: "bh",
  done: 0,
  total: 0,
  note: "queued",
  attempts: 0,
  enqueuedAt: 0,
  startedAt: null,
  finishedAt: null,
  beatAt: 0,
  error: null,
  resultBytes: 0,
  ...overrides,
})

describe("ending a run that is being replaced", () => {
  it("closes the document when it holds that message", async () => {
    const fake = installFakeChrome(() => ({ held: true }))
    expect(await stopRun("m1")).toBe(true)
    expect(fake.closed).toHaveLength(1)
  })

  it("leaves a document proving something else alone", async () => {
    const fake = installFakeChrome(() => ({ held: false }))
    expect(await stopRun("m1")).toBe(false)
    expect(fake.closed).toHaveLength(0)
  })

  it("does nothing when no document answers", async () => {
    const fake = installFakeChrome(() => {
      throw new Error("Could not establish connection")
    })
    expect(await stopRun("m1")).toBe(false)
    expect(fake.closed).toHaveLength(0)
  })
})

describe("the document asked whether it holds a message", () => {
  let fake: ReturnType<typeof installFakeChrome>
  beforeEach(() => {
    // `take` answers nothing, so the pump the queue starts with finds no work.
    fake = installFakeChrome(() => null)
    startProvingQueue()
  })

  it("says no while idle", () => {
    const replies: unknown[] = []
    fake.document()!({ channel: PROVE_CHANNEL, kind: "stop", id: "m1" }, {}, (r) => replies.push(r))
    expect(replies).toEqual([{ held: false }])
  })
})

describe("what a queued proof says", () => {
  it("names the wait when another invoice's proof is running", () => {
    expect(proofLine(queued({}), 0, true)).toBe("Queued behind another invoice's proof")
    expect(proofLine(queued({}), 0, false)).toBe("Queued, waiting for the prover")
  })
})
