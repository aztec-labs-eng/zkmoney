import assert from "node:assert/strict"
import { test } from "node:test"
import { afterEcho, afterReply } from "../../../src/logic/echo/echo.ts"

const one = { text: "1" }
const twelve = { text: "12" }

test("a field drops the echo of its own typing and takes any other text", () => {
  // Typed "1" then "12"; the engine echoes "1" late: the field keeps "12".
  assert.deepEqual(afterEcho([one, twelve], "1"), { sent: [twelve], adopt: false })
  assert.deepEqual(afterEcho([twelve], "12"), { sent: [], adopt: false })
  // Fill in sets an amount nobody typed.
  assert.deepEqual(afterEcho([], "31.00"), { sent: [], adopt: true })
})

test("a field takes a text it typed before, once the engine replied to that typing", () => {
  // Typed "1" and cleared it before the engine's text showed either, so no echo came back.
  const cleared = { text: "" }
  const left = afterReply(afterReply([one, cleared], one), cleared)
  assert.deepEqual(left, [])
  assert.equal(afterEcho(left, "1").adopt, true)
  // A reply that its echo came before changes nothing.
  assert.deepEqual(afterReply([twelve], one), [twelve])
})
