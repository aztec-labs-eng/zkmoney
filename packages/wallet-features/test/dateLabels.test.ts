/** Which day a date label reads as today comes from the caller's clock, never the device's. */
import { describe, expect, it } from "vitest"
import copy from "../src/dateLabels.copy"
import { dayOffset, formatDateLabel, localDay, rowDateLabel } from "../src/dateLabels"

const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).getTime()

describe("dayOffset", () => {
  it.each([
    ["the same day, minutes apart across noon", at(2, 0, 5), at(2, 23, 55), 0],
    ["the day before, a minute before midnight", at(1, 23, 59), at(2, 0, 0), 1],
    ["a week before", at(1, 12), at(8, 9), 7],
    ["a later day", at(3, 1), at(2, 23), -1],
  ])("counts %s", (_, timestamp, now, offset) => {
    expect(dayOffset(timestamp, now)).toBe(offset)
  })
})

describe("formatDateLabel", () => {
  it("reads now's day as today and the day before as yesterday", () => {
    const now = at(2, 0, 5)
    expect(formatDateLabel(at(2, 23, 55), now)).toBe(copy.today)
    expect(formatDateLabel(at(1, 23, 55), now)).toBe(copy.yesterday)
    expect(formatDateLabel(at(2, 23, 55), at(3, 0, 5))).toBe(copy.yesterday)
  })
})

describe("rowDateLabel", () => {
  it("gives today's and yesterday's rows their time, and an older row its full date", () => {
    const now = at(14, 18)
    expect(rowDateLabel(at(14, 16, 34), now).split(/,\s/)).toEqual([copy.today, "16:34"])
    expect(rowDateLabel(at(13, 9, 5), now).split(/,\s/)).toEqual([copy.yesterday, "09:05"])
    expect(rowDateLabel(at(12, 9), now).split(/\s/)).toEqual(["12", "Dec", "2026"])
  })
})

describe("localDay", () => {
  it("holds through a day, turns at midnight, and labels every date as the moment it narrows", () => {
    expect(localDay(at(2, 0, 5))).toBe(localDay(at(2, 23, 55)))
    expect(localDay(at(3, 0, 5))).not.toBe(localDay(at(2, 23, 55)))
    for (const now of [at(2, 0, 5), at(2, 23, 55)])
      for (const shown of [at(2, 12), at(1, 0, 5), at(1, 23, 55), new Date(2026, 10, 25).getTime()])
        expect(formatDateLabel(shown, localDay(now))).toBe(formatDateLabel(shown, now))
  })
})
