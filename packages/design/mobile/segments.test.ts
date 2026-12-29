import assert from "node:assert/strict"
import { test } from "node:test"
import { pillUnder, segmentAt } from "./segments.ts"

/** The segment picked when a finger lifts at `x`, on `count` segments that share 300 points. */
const pickedAt = (x: number, count: number) => segmentAt(pillUnder(x, 300, count))

test("the pill is centered under the finger", () => {
  assert.equal(pillUnder(30, 300, 5), 0)
  assert.equal(pillUnder(90, 300, 5), 1)
  assert.equal(pillUnder(120, 300, 5), 1.5)
  assert.equal(pillUnder(270, 300, 5), 4)
})

test("the pill stops at the first and the last segment, however far the finger goes", () => {
  assert.equal(pillUnder(10, 300, 5), 0)
  assert.equal(pillUnder(-200, 300, 5), 0)
  assert.equal(pillUnder(295, 300, 5), 4)
  assert.equal(pillUnder(900, 300, 5), 4)
})

test("the pick is the segment the finger is over when it lifts, however many share the width", () => {
  const cases = [
    {
      count: 5,
      at: [1, 59, 61, 119, 121, 179, 181, 239, 241, 299],
      picks: [0, 0, 1, 1, 2, 2, 3, 3, 4, 4],
    },
    { count: 3, at: [99, 101, 199, 201], picks: [0, 1, 1, 2] },
    { count: 2, at: [1, 149, 151, 299], picks: [0, 0, 1, 1] },
  ]
  for (const { count, at, picks } of cases)
    assert.deepEqual(
      at.map((x) => pickedAt(x, count)),
      picks,
    )
})
