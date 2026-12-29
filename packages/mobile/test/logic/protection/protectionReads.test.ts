import assert from "node:assert/strict"
import { mock, test } from "node:test"
import type { EngineProtection, EngineReply } from "@obsidion/mobile-engine/protocol"
import { followProtection } from "../../../src/logic/protection/protectionReads.ts"

const RETRIES = { retryMs: 1_000, retries: 2 }
const FAILED: EngineReply<"accountProtection"> = {
  ok: false,
  failure: { code: "unknown", unreachable: true },
}
const keys = (second: EngineProtection["second"]): EngineReply<"accountProtection"> => ({
  ok: true,
  value: { second },
})
const settle = () => new Promise((done) => setImmediate(done))

/** A phone whose engine answers each read with `answer`, and whose app the test sends away. */
function phone(answer: EngineReply<"accountProtection">) {
  const state = { answer, heard: [] as EngineProtection[], fronts: new Set<(s: string) => void>() }
  const front = {
    addEventListener(_: "change", listener: (s: string) => void) {
      state.fronts.add(listener)
      return { remove: () => void state.fronts.delete(listener) }
    },
  }
  const tell = (...states: string[]) => {
    for (const next of states) for (const listener of state.fronts) listener(next)
  }
  const stop = followProtection(
    async () => state.answer,
    front,
    (read) => state.heard.push(read),
    RETRIES,
  )
  return { state, tell, stop }
}

test("a phone key that stopped while the app was away shows once the app comes back", async () => {
  const { state, tell, stop } = phone(keys("phoneKey"))
  await settle()
  state.answer = keys("stopped")
  tell("inactive", "active")
  await settle()
  assert.deepEqual(state.heard, [{ second: "phoneKey" }])
  tell("background", "active")
  await settle()
  assert.deepEqual(state.heard, [{ second: "phoneKey" }, { second: "stopped" }])
  stop()
  assert.equal(state.fronts.size, 0)
})

test("a read that keeps failing tries a few times, then waits for the app to come back", async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] })
  t.after(() => mock.timers.reset())
  const { state, tell, stop } = phone(FAILED)
  await settle()
  mock.timers.tick(1_000)
  await settle()
  mock.timers.tick(2_000)
  await settle()
  state.answer = keys("phoneKey")
  mock.timers.tick(60_000)
  await settle()
  assert.deepEqual(state.heard, [])
  tell("background", "active")
  await settle()
  assert.deepEqual(state.heard, [{ second: "phoneKey" }])
  stop()
})

test("a read that answers after the stop is not heard", async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] })
  t.after(() => mock.timers.reset())
  const { state, stop } = phone(FAILED)
  await settle()
  state.answer = keys("phoneKey")
  stop()
  mock.timers.tick(1_000)
  await settle()
  assert.deepEqual(state.heard, [])
})
