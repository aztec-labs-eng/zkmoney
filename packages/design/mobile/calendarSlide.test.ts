import assert from "node:assert/strict"
import { test } from "node:test"
import { monthGrid } from "./calendarRange.ts"
import {
  cellAt,
  isSliding,
  moveSlide,
  slideRange,
  startSlide,
  type Slide,
} from "./calendarSlide.ts"

// November 2026 starts on a Sunday and ends on a Monday: six weeks, blank at both ends.
const MONTH = "2026-11"
const cells = monthGrid(MONTH).flat()
const cellOf = (day: number) => cells.indexOf(`${MONTH}-${String(day).padStart(2, "0")}`)

/** The slide of a finger that comes down on `from` and crosses each of `cells` in turn. */
function slid(from: number, over: readonly number[], max?: string): Slide | undefined {
  const start = startSlide(MONTH, cellOf(from), max)
  return start && over.reduce((slide, cell) => moveSlide(slide, MONTH, cell, max), start)
}
const rangeOf = (slide: Slide | undefined) => slide && slideRange(slide)

/** The cell of a grid of 50 by 44 cells under a finger. */
const at = (x: number, y: number) => cellAt(x, y, 350, 264, 6)

test("a finger picks the cell it is over, up to the grid's edges", () => {
  assert.equal(at(1, 1), 0)
  assert.equal(at(49, 43), 0)
  assert.equal(at(51, 43), 1)
  assert.equal(at(49, 45), 7)
  assert.equal(at(349, 263), 41)
})

test("a finger off the grid picks the nearest cell", () => {
  assert.equal(at(-40, 100), 14)
  assert.equal(at(900, 100), 20)
  assert.equal(at(175, -80), 3)
  assert.equal(at(175, 900), 38)
})

test("a finger that rolls a few points as it taps does not slide, whichever way it goes", () => {
  const from = { x: 100, y: 100 }
  assert.equal(isSliding(from, { x: 107, y: 94 }), false)
  assert.equal(isSliding(from, { x: 111, y: 100 }), true)
  assert.equal(isSliding(from, { x: 92, y: 92 }), true)
})

test("a slide picks every day between its ends, whichever way it goes", () => {
  const between = { from: "2026-11-05", to: "2026-11-18" }
  assert.deepEqual(rangeOf(slid(5, [cellOf(12), cellOf(18)])), between)
  assert.deepEqual(rangeOf(slid(18, [cellOf(11), cellOf(5)])), between)
})

test("the range follows a finger that turns back past the day it started on", () => {
  const over = [cellOf(14), cellOf(12), cellOf(10), cellOf(8)]
  const ranges = over.map((_, i) => rangeOf(slid(10, over.slice(0, i + 1))))
  assert.deepEqual(ranges, [
    { from: "2026-11-10", to: "2026-11-14" },
    { from: "2026-11-10", to: "2026-11-12" },
    { from: "2026-11-10", to: "2026-11-10" },
    { from: "2026-11-08", to: "2026-11-10" },
  ])
})

test("a finger that never leaves its day is a tap, and one that comes back to it is not", () => {
  assert.equal(slid(10, [cellOf(10), cellOf(10)])?.moved, false)
  assert.equal(slid(10, [cellOf(11), cellOf(10)])?.moved, true)
})

test("a slide stops at the month's first and last days", () => {
  assert.deepEqual(rangeOf(slid(3, [0])), { from: "2026-11-01", to: "2026-11-03" })
  assert.deepEqual(rangeOf(slid(24, [41])), { from: "2026-11-24", to: "2026-11-30" })
})

test("a slide stops at the last day that can be picked, and none starts after it", () => {
  const max = "2026-11-20"
  assert.deepEqual(rangeOf(slid(17, [cellOf(27)], max)), { from: "2026-11-17", to: max })
  assert.deepEqual(rangeOf(slid(20, [cellOf(16)], max)), { from: "2026-11-16", to: max })
  assert.equal(startSlide(MONTH, cellOf(21), max), undefined)
})

test("no slide starts outside the month", () => {
  assert.equal(startSlide(MONTH, 0), undefined)
  assert.equal(startSlide(MONTH, 41), undefined)
})
