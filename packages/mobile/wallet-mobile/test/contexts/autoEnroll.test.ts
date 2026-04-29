import { describe, expect, it } from "vitest"
import {
  BACKOFF_MS,
  backoffMs,
  decideAutoEnrollAction,
} from "../../src/contexts/autoEnroll"
import type { SponsorZkState } from "../../src/platform/fees/SponsorZkService"

describe("backoffMs", () => {
  it("returns the schedule for attempts 0..4", () => {
    expect(backoffMs(0)).toBe(5_000)
    expect(backoffMs(1)).toBe(15_000)
    expect(backoffMs(2)).toBe(60_000)
    expect(backoffMs(3)).toBe(300_000)
    expect(backoffMs(4)).toBe(900_000)
  })

  it("caps at the last slot for attempts beyond the schedule", () => {
    const cap = BACKOFF_MS[BACKOFF_MS.length - 1]
    expect(backoffMs(5)).toBe(cap)
    expect(backoffMs(10)).toBe(cap)
    expect(backoffMs(9_999)).toBe(cap)
  })
})

describe("decideAutoEnrollAction", () => {
  const states: SponsorZkState[] = ["idle", "enrolling", "enrolled", "error"]

  describe("accountExists is not true", () => {
    for (const accountExists of [false, undefined] as const) {
      for (const state of states) {
        it(`is noop when accountExists=${String(accountExists)} state=${state}`, () => {
          expect(
            decideAutoEnrollAction({ accountExists, state, attempt: 0 }),
          ).toEqual({ action: "noop" })
        })
      }
    }
  })

  describe("accountExists=true", () => {
    it("returns enroll when idle", () => {
      expect(
        decideAutoEnrollAction({ accountExists: true, state: "idle", attempt: 0 }),
      ).toEqual({ action: "enroll" })
    })

    it("returns noop when enrolling (guards against duplicate runs)", () => {
      expect(
        decideAutoEnrollAction({ accountExists: true, state: "enrolling", attempt: 0 }),
      ).toEqual({ action: "noop" })
    })

    it("returns reset-counter when enrolled", () => {
      expect(
        decideAutoEnrollAction({ accountExists: true, state: "enrolled", attempt: 3 }),
      ).toEqual({ action: "reset-counter" })
    })

    it("returns schedule-retry with backoff when error, using attempt count", () => {
      expect(
        decideAutoEnrollAction({ accountExists: true, state: "error", attempt: 0 }),
      ).toEqual({ action: "schedule-retry", delayMs: 5_000 })
      expect(
        decideAutoEnrollAction({ accountExists: true, state: "error", attempt: 2 }),
      ).toEqual({ action: "schedule-retry", delayMs: 60_000 })
      expect(
        decideAutoEnrollAction({ accountExists: true, state: "error", attempt: 4 }),
      ).toEqual({ action: "schedule-retry", delayMs: 900_000 })
      expect(
        decideAutoEnrollAction({ accountExists: true, state: "error", attempt: 99 }),
      ).toEqual({ action: "schedule-retry", delayMs: 900_000 })
    })
  })
})
