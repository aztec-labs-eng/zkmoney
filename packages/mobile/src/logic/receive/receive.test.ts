import assert from "node:assert/strict"
import { test } from "node:test"
import { depositView } from "./receive.ts"

test("shows the address to copy until it is copied, then waits", () => {
  assert.equal(depositView(false, undefined), "copy")
  assert.equal(depositView(true, undefined), "waiting")
  assert.equal(depositView(true, { address: "0xa", stage: "waiting" }), "waiting")
})

test("follows the deposit once funds arrive, copied or not", () => {
  assert.equal(depositView(false, { address: "0xa", stage: "arriving" }), "arriving")
  assert.equal(depositView(false, { address: "0xa", stage: "added" }), "added")
  assert.equal(depositView(true, { address: "0xa", stage: "stuck" }), "stuck")
})
