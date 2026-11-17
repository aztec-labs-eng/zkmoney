// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  formatPublicLimit,
  limitNoticeView,
  OVER_LIMIT,
  usdFigureGrouped,
  type LimitNoticeOperation,
} from "../../../src/core/services/limits/limitNotice"

const MAXIMUM = "$1,234.5"
const OPERATIONS: LimitNoticeOperation[] = ["deposit", "withdrawal", "move"]
const OVER = OPERATIONS.flatMap((operation) =>
  (["public", "protocol"] as const).map((problem) => [operation, problem] as const),
)

describe("limitNoticeView", () => {
  it.each(OPERATIONS)("a %s with no valuation names the limit and offers nothing", (operation) => {
    const notice = limitNoticeView({ operation, problem: "valuation", maximum: MAXIMUM })
    expect(notice.title).toBeUndefined()
    expect(notice.useMaximum).toBe(false)
    expect(notice.reason).toContain(formatPublicLimit())
    expect(notice.reason).not.toContain(MAXIMUM)
  })

  it.each(OVER)("a %s over the %s limit with a maximum names the maximum", (operation, problem) => {
    const notice = limitNoticeView({ operation, problem, maximum: MAXIMUM })
    expect(notice).toMatchObject({ title: OVER_LIMIT, useMaximum: true })
    expect(notice.reason).toContain(MAXIMUM)
    expect(notice.reason).not.toContain(formatPublicLimit())
  })

  it.each(OPERATIONS)(
    "a %s over the published limit with no maximum names the limit",
    (operation) => {
      const notice = limitNoticeView({ operation, problem: "public" })
      expect(notice).toMatchObject({ title: OVER_LIMIT, useMaximum: true })
      expect(notice.reason).toContain(formatPublicLimit())
    },
  )

  it.each(OPERATIONS)(
    "a %s over the network's maximum with no maximum names the operation",
    (operation) => {
      const notice = limitNoticeView({ operation, problem: "protocol" })
      expect(notice).toMatchObject({ title: OVER_LIMIT, useMaximum: true })
      expect(notice.reason).toContain(operation)
      expect(notice.reason).not.toContain(formatPublicLimit())
    },
  )

  it("gives each operation its own maximum line", () => {
    const lines = OPERATIONS.map(
      (operation) => limitNoticeView({ operation, problem: "public", maximum: MAXIMUM }).reason,
    )
    expect(new Set(lines).size).toBe(OPERATIONS.length)
  })
})

describe("usdFigureGrouped", () => {
  it.each([
    ["2499.65", "$2,499.65"],
    ["2500", "$2,500"],
    ["2500.1", "$2,500.10"],
    ["0.004", "<$0.01"],
    ["0", "$0"],
    ["n/a", "n/a"],
  ])("shows %s as %s", (display, figure) => {
    expect(usdFigureGrouped(display)).toBe(figure)
  })
})
