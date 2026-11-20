import assert from "node:assert/strict"
import { test } from "node:test"
import { withoutSign, withSign } from "./signedAmount.ts"

test("an amount field shows the sign before a figure, and nothing before none", () => {
  assert.equal(withSign("25.00"), "$25.00")
  assert.equal(withSign(""), "")
})

test("an amount field passes on what was typed without the sign it showed", () => {
  assert.equal(withoutSign("$25.00"), "25.00")
  assert.equal(withoutSign("$"), "")
  for (const value of ["", "0", "1234.5", "0.01"]) assert.equal(withoutSign(withSign(value)), value)
})

test("deleting the sign leaves the figure as typed", () => {
  assert.equal(withoutSign("25"), "25")
})
