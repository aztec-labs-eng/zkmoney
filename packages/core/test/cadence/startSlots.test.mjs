import assert from "node:assert/strict"
import { test } from "node:test"
import { MIN_START_GAP_MS, startSlots } from "../../dist/cadence/index.js"

const draws =
  (...values) =>
  () =>
    values.shift()

test("places each start in a random free slot of the window", () => {
  // 45 slots: the middle one, then the first and last of those left.
  const next = startSlots({ windowMs: 9_000, now: () => 0, random: draws(0.5, 0, 0.99) })
  assert.deepEqual([next(), next(), next()], [4_400, 0, 8_800])
})

test("starts callers past a full window one gap apart", () => {
  const next = startSlots({ windowMs: 100, now: () => 0, random: () => 0.5 })
  assert.deepEqual([next(), next(), next()], [0, MIN_START_GAP_MS, 2 * MIN_START_GAP_MS])
})
