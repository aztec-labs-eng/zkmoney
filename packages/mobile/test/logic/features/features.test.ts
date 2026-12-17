import assert from "node:assert/strict"
import { test } from "node:test"
import { featuresOf } from "../../../src/logic/features/features.ts"

test("turns on the search dock only when the build's extra says true", () => {
  assert.deepEqual(featuresOf({ features: { searchDock: true } }), { searchDock: true })
  assert.deepEqual(featuresOf({ features: { searchDock: false } }), { searchDock: false })
  assert.deepEqual(featuresOf({ features: { searchDock: "true" } }), { searchDock: false })
})

test("turns nothing on for a build with no features", () => {
  assert.deepEqual(featuresOf(undefined), { searchDock: false })
  assert.deepEqual(featuresOf(null), { searchDock: false })
  assert.deepEqual(featuresOf({}), { searchDock: false })
})
