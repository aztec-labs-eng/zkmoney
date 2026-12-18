import assert from "node:assert/strict"
import { test } from "node:test"
import { featuresOf } from "../../../src/logic/features/features.ts"

test("a feature is on only when the build's config turns it on", () => {
  assert.deepEqual(featuresOf({ features: { multiPasskey: true } }), {
    multiPasskey: true,
    searchDock: false,
  })
  assert.deepEqual(featuresOf({ features: { searchDock: true } }), {
    multiPasskey: false,
    searchDock: true,
  })
  for (const extra of [
    undefined,
    null,
    {},
    { features: {} },
    { features: { multiPasskey: false } },
    { features: { multiPasskey: "true" } },
    { multiPasskey: true },
    { features: { searchDock: false } },
    { features: { searchDock: "true" } },
    { searchDock: true },
  ])
    assert.deepEqual(
      featuresOf(extra),
      { multiPasskey: false, searchDock: false },
      JSON.stringify(extra),
    )
})
