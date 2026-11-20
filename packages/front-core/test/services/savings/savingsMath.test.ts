import { describe, expect, it } from "vitest"
import {
  SHARE,
  projectSavings,
  projectSavingsMonthly,
  projectValueAtomic,
  savingsFeePaybackNotice,
  savingsFeePaybackYears,
  savingsVaultSwapGain,
  savingsValue,
} from "../../../src/core/services/savings/savingsMath"

/** 5.5% and 4.5% a year, at `RATE_SCALE`. */
const RATE = 55n * 10n ** 15n
const LOW_RATE = 45n * 10n ** 15n

describe("savingsValue", () => {
  it("prices shares at the vault's assets per share", () => {
    const price = (107n * SHARE) / 100n
    expect(savingsValue((232492n * SHARE) / 10000n, price)).toBe((24876644n * SHARE) / 1000000n)
    expect(savingsValue(0n, price)).toBe(0n)
    expect(savingsValue(5n * SHARE, SHARE)).toBe(5n * SHARE)
  })
})

describe("projectValueAtomic", () => {
  it("carries a value forward at the rate, and leaves it alone with no time, no value or a zero rate", () => {
    const YEAR = 365 * 24 * 3600 * 1000
    const value = 1000n * SHARE
    const readAt = 1_700_000_000_000
    const later = projectValueAtomic(value, readAt, readAt + YEAR, RATE)
    expect(Number(later) / 1e18).toBeCloseTo(1055, 6)
    expect(projectValueAtomic(value, readAt, readAt + 1000, RATE)).toBeGreaterThan(value)
    expect(projectValueAtomic(value, readAt, readAt, RATE)).toBe(value)
    expect(projectValueAtomic(value, readAt, readAt - 1000, RATE)).toBe(value)
    expect(projectValueAtomic(0n, readAt, readAt + YEAR, RATE)).toBe(0n)
    expect(projectValueAtomic(value, readAt, readAt + YEAR, 0n)).toBe(value)
  })
})

describe("projectSavingsMonthly", () => {
  it("steps a month at a time, and its twelfth month is the first year", () => {
    const months = projectSavingsMonthly(500, 50, 12, RATE)
    const [year] = projectSavings(500, 50, 1, RATE)
    expect(months).toHaveLength(12)
    expect(months[11]).toEqual({
      month: 12,
      added: year.added,
      earned: year.earned,
      balance: year.balance,
    })
    // Each month compounds the last and adds the top-up.
    const rate = Math.expm1(Math.log1p(0.055) / 12)
    expect(months[0].balance).toBeCloseTo(500 * (1 + rate) + 50, 9)
    expect(months[1].balance).toBeCloseTo(months[0].balance * (1 + rate) + 50, 9)
    expect(months.map((m) => m.added)).toEqual(months.map((_, i) => 500 + 50 * (i + 1)))
    expect(projectSavingsMonthly(100, 0, 3, 0n)).toEqual([
      { month: 1, added: 100, earned: 0, balance: 100 },
      { month: 2, added: 100, earned: 0, balance: 100 },
      { month: 3, added: 100, earned: 0, balance: 100 },
    ])
  })
})

describe("savingsVaultSwapGain", () => {
  it("earns the rate difference on the net, and nothing into a vault that earns no more", () => {
    // $1,000 from 4.5% to 5.5%: $10 more a year.
    expect(savingsVaultSwapGain(1000n * SHARE, LOW_RATE, RATE)).toBe(10n * SHARE)
    expect(savingsVaultSwapGain(1000n * SHARE, RATE, LOW_RATE)).toBeUndefined()
    expect(savingsVaultSwapGain(1000n * SHARE, RATE, RATE)).toBeUndefined()
  })
})

describe("projectSavings", () => {
  it("adds the monthly top-up and compounds the balance, one row per year", () => {
    const rows = projectSavings(500, 50, 5, RATE)
    expect(rows).toHaveLength(5)
    expect(rows[0].added).toBe(1100)
    expect(rows[4].added).toBe(3500)
    expect(rows[0].balance).toBeGreaterThan(1140)
    expect(rows[0].balance).toBeLessThan(1150)
    expect(rows[4].earned).toBeGreaterThan(570)
    expect(rows[4].earned).toBeLessThan(600)
    expect(rows[4].balance).toBeCloseTo(rows[4].added + rows[4].earned, 6)
  })

  it("grows nothing at a zero rate", () => {
    const [row] = projectSavings(100, 10, 1, 0n)
    expect(row).toEqual({ year: 1, added: 220, earned: 0, balance: 220 })
  })
})

describe("savingsFeePaybackYears", () => {
  const DOLLAR = 10n ** 18n
  /** 3.8% a year, at `RATE_SCALE`. */
  const SKY = 38n * 10n ** 15n

  it("takes about 14 years for $1.00 at 3.8% to earn back a $0.66 fee", () => {
    const years = savingsFeePaybackYears(DOLLAR, (66n * DOLLAR) / 100n, SKY)
    expect(years).toBeCloseTo(13.59, 2)
  })

  it("pays back sooner on a larger amount", () => {
    const fee = (66n * DOLLAR) / 100n
    const small = savingsFeePaybackYears(10n * DOLLAR, fee, SKY)!
    const large = savingsFeePaybackYears(1000n * DOLLAR, fee, SKY)!
    expect(large).toBeLessThan(small)
    expect(large).toBeCloseTo(Math.log1p(0.00066) / Math.log1p(0.038), 10)
  })

  it("is zero with no fee, and never with no amount or no rate", () => {
    expect(savingsFeePaybackYears(DOLLAR, 0n, SKY)).toBe(0)
    expect(savingsFeePaybackYears(0n, DOLLAR, SKY)).toBeUndefined()
    expect(savingsFeePaybackYears(DOLLAR, DOLLAR, 0n)).toBeUndefined()
    expect(savingsFeePaybackYears(DOLLAR, DOLLAR, -SKY)).toBeUndefined()
  })
})

describe("savingsFeePaybackNotice", () => {
  const DOLLAR = 10n ** 18n
  const SKY = 38n * 10n ** 15n
  const FEE = (66n * DOLLAR) / 100n

  it("warns of a move whose first year's earnings do not cover its fee", () => {
    expect(savingsFeePaybackNotice(DOLLAR, FEE, SKY)).toBeCloseTo(13.59, 2)
    // $17 at 3.8% earns about $0.65 a year: just short of the fee.
    expect(savingsFeePaybackNotice(17n * DOLLAR, FEE, SKY)).toBeGreaterThan(1)
  })

  it("stays quiet once a year covers the fee, and when the rate says nothing", () => {
    expect(savingsFeePaybackNotice(18n * DOLLAR, FEE, SKY)).toBeUndefined()
    expect(savingsFeePaybackNotice(1000n * DOLLAR, FEE, SKY)).toBeUndefined()
    expect(savingsFeePaybackNotice(DOLLAR, FEE, 0n)).toBeUndefined()
  })
})
