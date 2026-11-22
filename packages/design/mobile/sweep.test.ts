import assert from "node:assert/strict"
import { test } from "node:test"
import { lightPath, sweepThenRest } from "./sweep.ts"

const linear = (t: number) => t

test("the light crosses over the sweep and rests at the far side for the rest of the cycle", () => {
  const pace = sweepThenRest(linear, 1500, 500)
  assert.equal(pace(0), 0)
  assert.equal(pace(0.375), 0.5)
  assert.equal(pace(0.75), 1)
  assert.equal(pace(0.9), 1)
  assert.equal(pace(1), 1)
})

test("the crossing follows the curve, stretched over the sweep", () => {
  const pace = sweepThenRest((t) => t * t, 1500, 500)
  assert.equal(pace(0.375), 0.25)
})

test("a light half the Shimmer's width starts fully off its left and ends fully off its right", () => {
  assert.deepEqual(lightPath(300, 0.5), { width: 150, from: -150, to: 300 })
})
