import assert from "node:assert/strict"
import { test } from "node:test"
import { copy } from "./time.copy.ts"
import { dayLabel, elapsed, rowTime } from "./time.ts"

/** 15 November 2026, 09:05, in the phone's time zone. */
const NOW = new Date(2026, 10, 15, 9, 5).getTime()

test("a row's date is today, yesterday, else its day and month, by the phone's calendar", () => {
  assert.equal(rowTime(new Date(2026, 10, 15, 0, 1).getTime(), NOW), `${copy.today}, 00:01`)
  assert.equal(dayLabel(new Date(2026, 10, 14, 23, 59).getTime(), NOW), copy.yesterday)
  assert.equal(dayLabel(new Date(2026, 10, 13, 23, 59).getTime(), NOW), `13 ${copy.months[10]}`)
  assert.equal(rowTime(new Date(2026, 2, 5, 17, 30).getTime(), NOW), `05 ${copy.months[2]}, 17:30`)
  // A day of another year names it, so it is never taken for this year's.
  assert.equal(dayLabel(new Date(2025, 2, 5, 17, 30).getTime(), NOW), `05 ${copy.months[2]} 2025`)
})

test("a wait reads in minutes and seconds, with hours once it passes one", () => {
  assert.deepEqual([0, 999, 24_000, 72_000, 600_000, 3_723_000, -5_000].map(elapsed), [
    "0:00",
    "0:00",
    "0:24",
    "1:12",
    "10:00",
    "1:02:03",
    "0:00",
  ])
})
