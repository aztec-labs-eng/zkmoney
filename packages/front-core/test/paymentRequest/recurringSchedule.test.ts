import { describe, it, expect } from "vitest"
import {
  duePeriodCount,
  nextDueAt,
  periodDueAt,
  recurringIntervalLabel,
  type RecurringSchedule,
} from "../../src/core/paymentRequest/recurringSchedule"

const DAY = 24 * 60 * 60 * 1000
const monthly = (startAt: number, extra: Partial<RecurringSchedule> = {}): RecurringSchedule => ({
  interval: { unit: "month", every: 1 },
  startAt,
  ...extra,
})

describe("periodDueAt", () => {
  it("keeps the start's day of the month and clamps it to short months", () => {
    const s = monthly(Date.UTC(2026, 0, 31, 9, 30))
    expect(new Date(periodDueAt(s, 1)).toISOString()).toBe("2026-02-28T09:30:00.000Z")
    expect(new Date(periodDueAt(s, 2)).toISOString()).toBe("2026-03-31T09:30:00.000Z")
    expect(new Date(periodDueAt(s, 13)).toISOString()).toBe("2027-02-28T09:30:00.000Z")
    expect(new Date(periodDueAt(s, 37)).toISOString()).toBe("2029-02-28T09:30:00.000Z")
  })

  it("handles leap years and multi-month steps", () => {
    const s: RecurringSchedule = {
      interval: { unit: "month", every: 3 },
      startAt: Date.UTC(2027, 10, 29),
    }
    expect(new Date(periodDueAt(s, 1)).toISOString()).toBe("2028-02-29T00:00:00.000Z")
    expect(new Date(periodDueAt(s, 2)).toISOString()).toBe("2028-05-29T00:00:00.000Z")
  })

  it("steps weeks by seven days", () => {
    const start = Date.UTC(2026, 9, 27)
    const s: RecurringSchedule = { interval: { unit: "week", every: 2 }, startAt: start }
    expect(periodDueAt(s, 3)).toBe(start + 42 * DAY)
  })
})

describe("duePeriodCount and nextDueAt", () => {
  const start = Date.UTC(2026, 0, 15)

  it("counts the start period as due on the start time", () => {
    expect(duePeriodCount(monthly(start), start - 1)).toBe(0)
    expect(duePeriodCount(monthly(start), start)).toBe(1)
    expect(duePeriodCount(monthly(start), Date.UTC(2026, 3, 14))).toBe(3)
    expect(nextDueAt(monthly(start), Date.UTC(2026, 3, 14))).toBe(Date.UTC(2026, 3, 15))
  })

  it("stops at the payment count", () => {
    const s = monthly(start, { count: 2 })
    expect(duePeriodCount(s, Date.UTC(2030, 0, 1))).toBe(2)
    expect(nextDueAt(s, Date.UTC(2026, 1, 15))).toBeUndefined()
  })

  it("stops at the end date", () => {
    const s = monthly(start, { endsAt: Date.UTC(2026, 2, 15) })
    expect(duePeriodCount(s, Date.UTC(2030, 0, 1))).toBe(3)
    expect(nextDueAt(s, Date.UTC(2026, 2, 15))).toBeUndefined()
  })
})

describe("recurringIntervalLabel", () => {
  it("names the common intervals", () => {
    expect(recurringIntervalLabel({ unit: "week", every: 1 })).toBe("Weekly")
    expect(recurringIntervalLabel({ unit: "week", every: 2 })).toBe("Every 2 weeks")
    expect(recurringIntervalLabel({ unit: "month", every: 1 })).toBe("Monthly")
    expect(recurringIntervalLabel({ unit: "month", every: 3 })).toBe("Every 3 months")
  })
})
