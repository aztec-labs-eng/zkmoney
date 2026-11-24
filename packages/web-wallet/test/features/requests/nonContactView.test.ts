import { describe, expect, it } from "vitest"
import { relativeTimeLabel } from "../../../src/ui/format"
import { fmt } from "../../../src/lib/fmt"
import copy from "../../../src/features/requests/NonContactRequestsScreen.copy"

const NOW = Date.UTC(2026, 8, 1, 12)
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

describe("relativeTimeLabel", () => {
  it("steps from minutes to days", () => {
    expect(relativeTimeLabel(NOW - 20_000, NOW)).toBe("Just now")
    expect(relativeTimeLabel(NOW - 5 * MINUTE, NOW)).toBe("5m ago")
    expect(relativeTimeLabel(NOW - 23 * HOUR, NOW)).toBe("23h ago")
    expect(relativeTimeLabel(NOW - 30 * HOUR, NOW)).toBe("Yesterday")
    expect(relativeTimeLabel(NOW - 6 * DAY, NOW)).toBe("6d ago")
  })

  it("falls back to a date after a week", () => {
    expect(relativeTimeLabel(NOW - 8 * DAY, NOW)).not.toMatch(/ago$/)
  })
})
