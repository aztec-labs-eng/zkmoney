import assert from "node:assert/strict"
import { test } from "node:test"
import { swipeDismisses } from "./swipeDismiss.ts"

test("a row leaves when dragged a third of its width to the left, or flicked left", () => {
  assert.equal(swipeDismisses(-121, 0, 360), true)
  assert.equal(swipeDismisses(-60, -0.8, 360), true)
  assert.equal(swipeDismisses(-60, -0.2, 360), false)
  assert.equal(swipeDismisses(40, -0.8, 360), false)
})
