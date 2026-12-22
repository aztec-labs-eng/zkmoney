import assert from "node:assert/strict"
import { test } from "node:test"
import { afterEcho } from "../../src/hooks/useEchoed.ts"

test("a field drops the echo of its own typing and takes any other text", () => {
  // Typed "1" then "12"; the engine echoes "1" late: the field keeps "12".
  assert.deepEqual(afterEcho(["1", "12"], "1"), { sent: ["12"], adopt: false })
  assert.deepEqual(afterEcho(["12"], "12"), { sent: [], adopt: false })
  // Fill in sets an amount nobody typed.
  assert.deepEqual(afterEcho([], "31.00"), { sent: [], adopt: true })
})
