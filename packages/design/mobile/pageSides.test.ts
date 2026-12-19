import assert from "node:assert/strict"
import { test } from "node:test"
import { pageSides } from "./pageSides.ts"

const sizes = { side: 16, column: 560 }

test("a phone's page keeps its side inset and fills the width", () => {
  assert.deepEqual(pageSides(393, { left: 0, right: 0 }, sizes), { left: 16, right: 16 })
})

test("a page stays clear of a side rail, such as iPhone Duo's folded display", () => {
  assert.deepEqual(pageSides(466, { left: 0, right: 68 }, sizes), { left: 16, right: 84 })
})

test("on a wide window the page is a column at most the column's width, centered in the safe area", () => {
  const insets = { left: 0, right: 68 }
  const { left, right } = pageSides(951, insets, sizes)
  assert.equal(951 - left - right, 560)
  assert.equal(left - insets.left, right - insets.right)
})
