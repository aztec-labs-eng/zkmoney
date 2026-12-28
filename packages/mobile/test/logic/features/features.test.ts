import assert from "node:assert/strict"
import { test } from "node:test"
import { featuresOf } from "../../../src/logic/features/features.ts"

const OFF = { multiPasskey: false, searchDock: false, splitBill: false }

test("a feature is on only when the build's config turns it on", () => {
  assert.deepEqual(featuresOf({ features: { multiPasskey: true } }), { ...OFF, multiPasskey: true })
  assert.deepEqual(featuresOf({ features: { splitBill: true } }), { ...OFF, splitBill: true })
  for (const extra of [
    undefined,
    null,
    {},
    { features: {} },
    { features: { multiPasskey: false } },
    { features: { multiPasskey: "true" } },
    { features: { splitBill: "true" } },
    { multiPasskey: true },
  ])
    assert.deepEqual(featuresOf(extra), OFF, JSON.stringify(extra))
})

test("the search dock is on only when the build's config turns it on", () => {
  assert.equal(featuresOf({ features: { searchDock: true } }).searchDock, true)
  for (const extra of [
    undefined,
    null,
    {},
    { features: {} },
    { features: { searchDock: false } },
    { features: { searchDock: "true" } },
    { searchDock: true },
  ])
    assert.equal(featuresOf(extra).searchDock, false, JSON.stringify(extra))
})
