import assert from "node:assert/strict"
import { test } from "node:test"
import { copy } from "../../../src/logic/time/time.copy.ts"
import {
  dayLabel,
  elapsed,
  longDay,
  monthName,
  rowDate,
  rowTime,
  shortDay,
} from "../../../src/logic/time/time.ts"

/** 15 November 2026, 09:05, in the phone's time zone. */
const NOW = new Date(2026, 10, 15, 9, 5).getTime()

test("a row's date is today, yesterday, else its day and month, by the phone's calendar", () => {
  assert.equal(rowTime(new Date(2026, 10, 15, 0, 1).getTime(), NOW), `${copy.today}, 00:01`)
  assert.equal(dayLabel(new Date(2026, 10, 14, 23, 59).getTime(), NOW), copy.yesterday)
  assert.equal(
    dayLabel(new Date(2026, 10, 13, 23, 59).getTime(), NOW),
    `13${copy.suffixes[0]} ${copy.months[10]}`,
  )
  assert.equal(
    rowTime(new Date(2026, 2, 5, 17, 30).getTime(), NOW),
    `5${copy.suffixes[0]} ${copy.months[2]}, 17:30`,
  )
  // A day of another year names it, so it is never taken for this year's.
  assert.equal(
    dayLabel(new Date(2025, 2, 5, 17, 30).getTime(), NOW),
    `5${copy.suffixes[0]} ${copy.months[2]} 2025`,
  )
})

test("a row under no day's label says the time today and yesterday, and the short day before that", () => {
  const today = new Date(2026, 10, 15, 0, 1).getTime()
  const yesterday = new Date(2026, 10, 14, 23, 59).getTime()
  assert.equal(rowDate(today, NOW), rowTime(today, NOW))
  assert.equal(rowDate(yesterday, NOW), rowTime(yesterday, NOW))
  assert.equal(rowDate(new Date(2026, 8, 5, 17, 30).getTime(), NOW), "5 Sep")
  assert.equal(rowDate(new Date(2025, 8, 5, 17, 30).getTime(), NOW), "5 Sep 2025")
})

test("a day of the month reads as an ordinal, with 11th to 13th as the exceptions", () => {
  const day = (n: number) => dayLabel(new Date(2026, 9, n).getTime(), NOW).split(" ")[0]
  const [th, st, nd, rd] = copy.suffixes
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 30, 31].map(day), [
    `1${st}`,
    `2${nd}`,
    `3${rd}`,
    `4${th}`,
    `11${th}`,
    `12${th}`,
    `13${th}`,
    `21${st}`,
    `22${nd}`,
    `23${rd}`,
    `30${th}`,
    `31${st}`,
  ])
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

test("a calendar day reads short on a filter and in full aloud, and a month by its name", () => {
  const november = copy.months[10]!
  assert.equal(shortDay("2026-11-05", false), `5 ${november.slice(0, 3)}`)
  assert.equal(shortDay("2026-11-05", true), `5 ${november.slice(0, 3)} 2026`)
  assert.equal(longDay("2026-11-05"), `5 ${november} 2026`)
  assert.equal(monthName("2026-11"), `${november} 2026`)
})
