import { describe, expect, it } from "vitest"
import {
  apyFromSsr,
  daiToShares,
  daysToEarn,
  grow,
  projectLumpSum,
  projectSeries,
  projectValueAtomic,
  sharesToDai,
  simpleEarnings,
  ssrFromApy,
} from "../../../src/core/services/earn/earnMath"

const APY = 0.055
const YEAR = 365 * 24 * 3600 * 1000
const WAD = 10n ** 18n

describe("earnMath", () => {
  it("grows a balance by the APY over a year and leaves zero alone", () => {
    expect(grow(1000, YEAR, APY)).toBeCloseTo(1055, 6)
    expect(grow(0, YEAR, APY)).toBe(0)
    expect(grow(1000, -5, APY)).toBe(1000)
  })

  it("projects a lump sum using effective annual yield", () => {
    expect(projectLumpSum(1000, 1, APY)).toBeCloseTo(1055, 6)
    expect(projectLumpSum(1000, 0, APY)).toBe(1000)
    expect(projectLumpSum(1000, 10, APY)).toBeCloseTo(1000 * 1.055 ** 10, 6)
    expect(projectSeries(1000, 0, 1, APY).at(-1)!.total).toBeCloseTo(1055, 6)
    expect(projectSeries(1000, 100, 1, APY).at(-1)!.total).toBeCloseTo(2284.96, 2)
    const day = projectLumpSum(1000, 1 / 365, APY)
    expect(day).toBeCloseTo(grow(1000, YEAR / 365, APY), 10)
  })

  it("projects a series one point per month with contributions tracked separately", () => {
    const points = projectSeries(1000, 100, 10, APY)
    expect(points).toHaveLength(120)
    expect(points[0].months).toBe(1)
    expect(points[119].contributions).toBe(1000 + 100 * 120)
    expect(points[119].total).toBeGreaterThan(points[119].contributions)
    // Without a rate the total is only the contributions.
    expect(projectSeries(0, 0, 1, APY).every((p) => p.total === 0)).toBe(true)
    expect(projectSeries(1000, 0, 1, 0).every((p) => p.total === 1000)).toBe(true)
  })

  it("quotes simple earnings and the days to the first dollar", () => {
    const per = simpleEarnings(1000, APY)
    expect(per.year).toBeCloseTo(55, 6)
    expect(per.month).toBeCloseTo(55 / 12, 6)
    expect(per.day).toBeCloseTo(55 / 365, 6)
    expect(daysToEarn(1000, APY)).toBe(7)
    expect(daysToEarn(1000, APY, 10)).toBe(67)
    expect(daysToEarn(0, APY)).toBe(Infinity)
    expect(daysToEarn(1000, 0)).toBe(Infinity)
  })

  it("converts Sky's per-second RAY rate to a yearly fraction and back", () => {
    // Sky's published figure for a 5% savings rate.
    expect(apyFromSsr(1000000001547125957863212448n)).toBeCloseTo(0.05, 9)
    expect(apyFromSsr(10n ** 27n)).toBe(0)
    expect(ssrFromApy(0)).toBe(10n ** 27n)
    expect(apyFromSsr(ssrFromApy(APY))).toBeCloseTo(APY, 9)
  })

  it("projects a base-unit value forward at the rate and never backward", () => {
    const value = 1000n * WAD
    const readAt = 1_700_000_000_000
    const later = projectValueAtomic(value, readAt, readAt + YEAR, APY)
    expect(Number(later) / 1e18).toBeCloseTo(1055, 6)
    expect(projectValueAtomic(value, readAt, readAt + 1000, APY)).toBeGreaterThan(value)
    expect(projectValueAtomic(value, readAt, readAt, APY)).toBe(value)
    expect(projectValueAtomic(value, readAt, readAt - 1000, APY)).toBe(value)
    expect(projectValueAtomic(0n, readAt, readAt + YEAR, APY)).toBe(0n)
    expect(projectValueAtomic(value, readAt, readAt + YEAR, 0)).toBe(value)
    expect(projectValueAtomic(value, readAt, readAt + YEAR, Number.NaN)).toBe(value)
  })

  it("moves between shares and DAI at a share price, flooring dust", () => {
    const price = (105n * WAD) / 100n
    expect(sharesToDai(1000n * WAD, price)).toBe(1050n * WAD)
    expect(sharesToDai(1000n * WAD, WAD)).toBe(1000n * WAD)
    expect(daiToShares(1050n * WAD, price)).toBe(1000n * WAD)
    expect(daiToShares(1n, price)).toBe(0n)
    expect(sharesToDai(daiToShares(999n * WAD, price), price)).toBeLessThanOrEqual(999n * WAD)
    expect(() => daiToShares(WAD, 0n)).toThrow()
  })
})
