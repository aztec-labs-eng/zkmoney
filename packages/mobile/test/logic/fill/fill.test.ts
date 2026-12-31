import assert from "node:assert/strict"
import { test } from "node:test"
import { sentences } from "../../../src/logic/fill/fill.ts"

test("parts read as sentences, with one period after each and none doubled", () => {
  assert.equal(sentences("Sent to @leo", "On its way."), "Sent to @leo. On its way.")
  assert.equal(
    sentences("Preparing…", "Sending $25.00 to @leo"),
    "Preparing… Sending $25.00 to @leo.",
  )
  assert.equal(sentences("It failed.", undefined, false, "Try again?"), "It failed. Try again?")
})
