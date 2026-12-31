import assert from "node:assert/strict"
import { test } from "node:test"
import { lightPath, lightSteps, steppedLightPath, sweepThenRest } from "./sweep.ts"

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

test("a light in steps rises from nearly clear at its sides to nearly full at its middle, the same on both sides", () => {
  assert.deepEqual(lightSteps(4), [0.25, 0.75, 0.75, 0.25])
  const steps = lightSteps(16)
  assert.equal(steps.length, 16)
  assert.deepEqual(steps, [...steps].reverse())
  assert.ok(steps.every((step) => step > 0 && step < 1))
  assert.equal(Math.max(...steps), steps[7])
})

test("each step of the light rises by the same amount towards its middle", () => {
  const steps = lightSteps(16)
  for (let step = 1; step < 8; step++) assert.equal(steps[step]! - steps[step - 1]!, 1 / 8)
})

test("a stepped light is 16 steps of whole pixels that start off the figure's left and end off its right", () => {
  assert.deepEqual(steppedLightPath(200, 0.55, 16, 3), { step: 7, width: 112, from: -112, to: 200 })
})

test("every step of a stepped light is a whole number of pixels, and the light keeps about its share", () => {
  for (const scale of [2, 2.625, 3]) {
    for (let width = 40; width <= 400; width += 0.25) {
      const { step, width: light } = steppedLightPath(width, 0.55, 16, scale)
      const pixels = step * scale
      assert.ok(Math.abs(pixels - Math.round(pixels)) < 1e-9, `${width}pt at ${scale}x`)
      assert.ok(Math.abs(light - width * 0.55) <= 16 / (2 * scale) + 1e-9, `${width}pt at ${scale}x`)
    }
  }
})
