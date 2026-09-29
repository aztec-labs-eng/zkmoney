import { describe, expect, it } from "vitest"
import {
  daysToEarn,
  EARN_APY,
  grow,
  projectLumpSum,
  projectSeries,
  simpleEarnings,
  splitTicking,
  usdCompact,
  usdKilo,
} from "../src/features/earn/earnMath"

const YEAR = 365.25 * 24 * 3600 * 1000

describe("earnMath", () => {
  it("grows a balance by the APY over a year and leaves zero alone", () => {
    expect(grow(1000, YEAR)).toBeCloseTo(1000 * (1 + EARN_APY), 6)
    expect(grow(0, YEAR)).toBe(0)
    expect(grow(1000, -5)).toBe(1000)
  })

  it("projects a lump sum with monthly compounding", () => {
    expect(projectLumpSum(1000, 1)).toBeCloseTo(1000 * Math.pow(1 + EARN_APY / 12, 12), 6)
    expect(projectLumpSum(1000, 0)).toBe(1000)
  })

  it("projects a series one point per month with contributions tracked separately", () => {
    const points = projectSeries(1000, 100, 10)
    expect(points).toHaveLength(120)
    expect(points[0].months).toBe(1)
    expect(points[119].contributions).toBe(1000 + 100 * 120)
    expect(points[119].total).toBeGreaterThan(points[119].contributions)
    // Without a rate the total is only the contributions.
    expect(projectSeries(0, 0, 1).every((p) => p.total === 0)).toBe(true)
  })

  it("quotes simple earnings and the days to the first dollar", () => {
    const per = simpleEarnings(1000)
    expect(per.year).toBeCloseTo(55, 6)
    expect(per.month).toBeCloseTo(55 / 12, 6)
    expect(per.day).toBeCloseTo(55 / 365, 6)
    expect(daysToEarn(1000)).toBe(7)
    expect(daysToEarn(0)).toBe(Infinity)
  })

  it("formats axis, compact and ticking figures", () => {
    expect(usdKilo(16686.8)).toBe("$16.7k")
    expect(usdKilo(10000)).toBe("$10k")
    expect(usdKilo(850)).toBe("$850")
    expect(usdCompact(1000)).toBe("$1,000")
    expect(usdCompact(1000.02)).toBe("$1,000.02")
    expect(splitTicking(1000.001183)).toEqual({ whole: "$1,000.00", ticking: "1183" })
    expect(splitTicking(0)).toEqual({ whole: "$0.00", ticking: "0000" })
  })
})
