import assert from "node:assert/strict"
import { test } from "node:test"
import {
  afterEcho,
  echoState,
  replyEcho,
  syncEcho,
  typeEcho,
} from "../../../src/logic/echo/echo.ts"

const one = { text: "1" }
const twelve = { text: "12" }

test("a field drops the echo of its own typing and takes any other text", () => {
  // Typed "1" then "12"; the engine echoes "1" late: the field keeps "12".
  assert.deepEqual(afterEcho([one, twelve], "1"), { sent: [twelve], adopt: false })
  assert.deepEqual(afterEcho([twelve], "12"), { sent: [], adopt: false })
  // Fill in sets an amount nobody typed.
  assert.deepEqual(afterEcho([], "31.00"), { sent: [], adopt: true })
})

test("a reply that beats an async store render does not let the delayed echo clobber newer typing", () => {
  let state = echoState("")
  state = typeEcho(state, "1", one)
  state = typeEcho(state, "12", twelve)
  // Reply for "1" arrives before "1" renders from the store.
  state = replyEcho(state, one, true)
  // Delayed echo "1" arrives next: "12" stays intact.
  state = syncEcho(state, "1")
  assert.equal(state.typed, "12")
  // Double-evaluating syncEcho with the same value (StrictMode / concurrent render) is idempotent.
  assert.equal(syncEcho(state, "1"), state)
  state = syncEcho(state, "12")
  assert.equal(state.typed, "12")
  assert.deepEqual(state.sent, [])
})

test("a field takes a text it typed before, once the engine replied to that typing", () => {
  // Typed "1" and cleared it before the engine's text showed either, so no echo came back.
  const cleared = { text: "" }
  let state = echoState("")
  state = typeEcho(state, "1", one)
  state = typeEcho(state, "", cleared)
  state = replyEcho(state, one, true)
  state = replyEcho(state, cleared, true)
  assert.deepEqual(state.sent, [])
  // Fill in sets "1", which is adopted because the earlier typing settled back to "".
  state = syncEcho(state, "1")
  assert.equal(state.typed, "1")
})

test("a failed send resyncs the field to the engine's last value when no newer edit is pending", () => {
  let state = echoState("")
  state = typeEcho(state, "50", { text: "50" })
  const failed = state.sent[0]!
  state = replyEcho(state, failed, false)
  assert.equal(state.typed, "")
  assert.deepEqual(state.sent, [])
})
