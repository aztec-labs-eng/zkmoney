import { describe, expect, it } from "vitest"
import { dayLabel, groupByDay } from "../src/ui/screens/activityGroups"

// Local-noon anchor so day math never crosses midnight under any TZ offset.
const NOW = new Date(2026, 7, 18, 12, 0, 0).getTime()
const DAY = 24 * 60 * 60 * 1000

describe("dayLabel", () => {
  it("labels the current and previous day relatively", () => {
    expect(dayLabel(NOW, NOW)).toBe("Today")
    expect(dayLabel(NOW - DAY, NOW)).toBe("Yesterday")
  })

  it("labels older same-year days as day + month and other years with the year", () => {
    expect(dayLabel(new Date(2026, 6, 2, 12, 0).getTime(), NOW)).toBe("02 July")
    expect(dayLabel(new Date(2025, 11, 31, 12, 0).getTime(), NOW)).toBe("31 December 2025")
  })
})

describe("groupByDay", () => {
  it("buckets a newest-first list under date headers, preserving order", () => {
    const entries = [
      { ts: NOW, id: "a" },
      { ts: NOW - 60_000, id: "b" },
      { ts: NOW - DAY, id: "c" },
      { ts: NOW - 40 * DAY, id: "d" },
    ]
    const groups = groupByDay(entries, NOW)
    expect(groups.map((g) => g.label)).toEqual(["Today", "Yesterday", "09 July"])
    expect(groups[0].entries.map((e) => e.id)).toEqual(["a", "b"])
    expect(groups[1].entries.map((e) => e.id)).toEqual(["c"])
  })

  it("returns nothing for an empty list", () => {
    expect(groupByDay([], NOW)).toEqual([])
  })
})
