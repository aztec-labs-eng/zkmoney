/**
 * What the wallet says about the sponsored allowance, in AZTEC. An empty allowance that renews
 * blocks nothing.
 */
import { describe, expect, it } from "vitest"
import { deriveAllowanceState, type AllowanceSnapshot } from "@obsidion/front-core/headless"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import {
  allowanceRowValue,
  aztecFigure,
  formatPeriod,
  sponsoredActionBlock,
} from "../../src/allowance/allowanceView"
import copy from "../../src/allowance/allowanceView.copy"

type Ready = Extract<AllowanceSnapshot, { status: "ready" }>

const AZTEC = 10n ** 18n
const CENT = AZTEC / 100n

const ready = (over: Partial<ClaimFpcAllowance>): Ready => {
  const allowance = {
    subscribed: true,
    spendable: 0n,
    allowance: 500n * AZTEC,
    refillPeriod: 86_400,
    ...over,
  }
  return {
    status: "ready",
    read: { fpcAddress: "0xf9c", railId: 1, payer: "alice", allowance },
    state: deriveAllowanceState(allowance),
    refreshing: false,
  }
}

describe("aztecFigure", () => {
  /** The figure `aztecFigure` shows for `amount`, before its unit. */
  const shown = (amount: bigint) => {
    const [figure, unit, ...rest] = aztecFigure(amount).split(" ")
    expect(unit).toBe(copy.aztec)
    expect(rest).toEqual([])
    return figure
  }

  it.each([
    ["a whole amount without decimals", 500n * AZTEC, "500"],
    ["at most two decimals", 48_765n * CENT, "487.65"],
    ["no trailing zero", 48_760n * CENT, "487.6"],
    ["a fraction of a cent rounded down", 48_766n * CENT - 1n, "487.65"],
    ["an amount no float holds, exactly", 123_456_789_012_345_678n * AZTEC, "123456789012345678"],
    ["none as zero", 0n, "0"],
    ["dust as less than a cent, never as none", 1n, "<0.01"],
  ])("shows %s", (_, amount, figure) => {
    expect(shown(amount)).toBe(figure)
  })
})

describe("sponsoredActionBlock", () => {
  it("says the allowance does not renew when the allowance proves the block, and nothing otherwise", () => {
    expect(sponsoredActionBlock(true)).toBe(copy.doesNotRenew)
    expect(sponsoredActionBlock(false)).toBeUndefined()
  })
})

describe("formatPeriod", () => {
  it("states a refill period plainly", () => {
    expect(formatPeriod(86_400)).toBe(copy.period.hours(24))
    expect(formatPeriod(7 * 86_400)).toBe(copy.period.days(7))
    expect(formatPeriod(3_600)).toBe(copy.period.hours(1))
    expect(formatPeriod(90)).toBe(copy.period.seconds(90))
  })
})

describe("allowanceRowValue", () => {
  it("gives each allowance state and each read its own value", () => {
    const values = [
      allowanceRowValue(ready({ spendable: 42n * AZTEC })),
      allowanceRowValue(ready({ subscribed: false })),
      allowanceRowValue(ready({})),
      allowanceRowValue({ status: "unavailable", error: new Error("x") }),
      allowanceRowValue({ status: "loading" }),
    ]
    expect(new Set(values).size).toBe(values.length)
  })

  it("shows the AZTEC left, and none on an empty allowance whether or not it renews", () => {
    expect(allowanceRowValue(ready({ spendable: 48_765n * CENT }))).toContain("487.65")
    const empty = allowanceRowValue(ready({}))
    expect(empty).toContain(aztecFigure(0n))
    expect(allowanceRowValue(ready({ refillPeriod: 0 }))).toBe(empty)
  })
})
