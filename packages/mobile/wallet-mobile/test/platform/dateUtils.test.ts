import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getUtcDateInt } from "../../src/platform/fees/dateUtils"

describe("getUtcDateInt", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("formats as YYYYMMDD using UTC", () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 0, 5, 12, 0, 0))) // 2026-01-05
    expect(getUtcDateInt()).toBe(20260105)
  })

  it("zero-pads single-digit months and days via numeric math", () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 8, 9, 0, 0, 0))) // 2026-09-09
    expect(getUtcDateInt()).toBe(20260909)
  })

  it("rolls to the next UTC day at midnight UTC regardless of local tz", () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 3, 17, 23, 59, 59)))
    expect(getUtcDateInt()).toBe(20260417)
    vi.setSystemTime(new Date(Date.UTC(2026, 3, 18, 0, 0, 0)))
    expect(getUtcDateInt()).toBe(20260418)
  })
})
