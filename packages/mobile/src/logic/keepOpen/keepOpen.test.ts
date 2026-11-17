import type { EngineOperation, EngineState } from "@obsidion/mobile-engine/protocol"
import assert from "node:assert/strict"
import { test } from "node:test"
import { copy } from "./keepOpen.copy.ts"
import { followLeaveNotice } from "./keepOpen.ts"

/** The page's posts, driven by the test, and every word the native notice was given. */
function fakes() {
  let state: EngineState | undefined
  const listeners = new Set<() => void>()
  const calls: [string | null, string | null][] = []
  return {
    calls,
    engine: {
      getState: () => state,
      subscribe(listener: () => void) {
        listeners.add(listener)
        return () => void listeners.delete(listener)
      },
    },
    native: {
      setLeaveNotice(title: string | null, body: string | null) {
        calls.push([title, body])
        return Promise.resolve()
      },
    },
    post(operation?: Partial<EngineOperation>) {
      state = { account: { operation } } as unknown as EngineState
      for (const listener of listeners) listener()
    },
  }
}

const SEND = { id: "one", flow: "send", summary: "$5 to @bob" } as const

test("arms the notice with the summary while the line is keep, and disarms it once it is safe", () => {
  const { calls, engine, native, post } = fakes()
  followLeaveNotice(engine, native)
  assert.deepEqual(calls, [])

  post({ ...SEND, line: "keep" })
  post({ ...SEND, line: "keep" })
  assert.deepEqual(calls, [["$5 to @bob", copy.leaveBody]])

  post({ ...SEND, line: "safe" })
  post(undefined)
  assert.deepEqual(calls, [
    ["$5 to @bob", copy.leaveBody],
    [null, null],
  ])
})

test("rewords the notice for the next transaction, and stops following when told", () => {
  const { calls, engine, native, post } = fakes()
  post({ ...SEND, line: "keep" })
  const stop = followLeaveNotice(engine, native)
  assert.deepEqual(calls, [["$5 to @bob", copy.leaveBody]])

  post({ id: "two", flow: "withdraw", summary: "$2 to 0xb0b…", line: "keep" })
  assert.deepEqual(calls.at(-1), ["$2 to 0xb0b…", copy.leaveBody])
  stop()
  post(undefined)
  assert.equal(calls.length, 2)
})

test("loses only the reminder when the native module cannot take it", async () => {
  const { engine, post } = fakes()
  followLeaveNotice(engine, { setLeaveNotice: () => Promise.reject(new Error("no host")) })
  post({ ...SEND, line: "keep" })
  await new Promise((resolve) => setImmediate(resolve))
})
