import assert from "node:assert/strict"
import { test } from "node:test"
import { pullCloses, swipeDismisses } from "./swipeDismiss.ts"

test("a row leaves when dragged a third of its width to the left, or flicked left", () => {
  assert.equal(swipeDismisses(-121, 0, 360), true)
  assert.equal(swipeDismisses(-60, -0.8, 360), true)
  assert.equal(swipeDismisses(-60, -0.2, 360), false)
  assert.equal(swipeDismisses(40, -0.8, 360), false)
})

test("a full sheet closes when pulled a tenth of its height down past its top, or flicked down there", () => {
  assert.equal(pullCloses(-88, 0, 874), true)
  assert.equal(pullCloses(-20, -0.8, 874), true)
  assert.equal(pullCloses(-60, -0.2, 874), false)
  assert.equal(pullCloses(40, -0.8, 874), false)
})
