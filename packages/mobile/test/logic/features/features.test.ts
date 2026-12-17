import assert from "node:assert/strict"
import { test } from "node:test"
import { featuresOf } from "../../../src/logic/features/features.ts"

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
