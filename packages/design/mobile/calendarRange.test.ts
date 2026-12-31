import assert from "node:assert/strict"
import { test } from "node:test"
import * as web from "../web/src/calendarRange.ts"
import { addMonths, isInRange, monthGrid, monthOfDay, nextRange } from "./calendarRange.ts"

const MONTHS = Array.from({ length: 60 }, (_, i) => web.addMonths("2024-01", i))

test("the app's calendar lays out each month as the web's does", () => {
  for (const month of MONTHS) {
    assert.deepEqual(monthGrid(month), web.monthGrid(month), month)
    for (const step of [-1, 1, 13]) assert.equal(addMonths(month, step), web.addMonths(month, step))
  }
})

test("picking days makes the ranges the web's calendar makes", () => {
  const days = ["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-31"]
  const ranges = [{}, ...days.flatMap((from) => [{ from }, ...days.map((to) => ({ from, to }))])]
  for (const range of ranges)
    for (const day of days) {
      assert.deepEqual(nextRange(range, day), web.nextRange(range, day))
      assert.equal(isInRange(day, range), web.isInRange(day, range))
      assert.equal(monthOfDay(day), web.monthOfDay(day))
    }
})
