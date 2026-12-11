import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { depositAmounts } from "../../../src/core/services/deposits/depositAmounts"

/** The whole deduction, raw units: 0.25 @ 18dp. */
const FEE = "250000000000000000"
const units = (amount: string) => parseUnits(amount, 18).toString()

describe("depositAmounts", () => {
  it("derives gross/net/fee for a pending record (gross from the funded amount)", () => {
    const a = depositAmounts({ amountAtomic: units("100"), fee: FEE })
    expect(a.grossAtomic).toBe(100000000000000000000n)
    expect(a.netAtomic).toBe(99750000000000000000n)
    expect(a.feeAtomic).toBe(250000000000000000n)
    expect(a.grossAtomic).toBe(a.netAtomic + a.feeAtomic)
    expect(a.netDisplay).toBe("99.75")
    expect(a.feeKnown).toBe(true)
  })

  it("uses authoritative netAmount and reconstructs gross for a claimed record", () => {
    // `amountAtomic` is already net once claimed: the helper must ignore it for gross.
    const a = depositAmounts({
      amountAtomic: units("99.75"),
      netAmount: "99750000000000000000",
      fee: FEE,
    })
    expect(a.netAtomic).toBe(99750000000000000000n)
    expect(a.grossAtomic).toBe(100000000000000000000n)
    expect(a.grossDisplay).toBe("100")
    expect(a.feeDisplay).toBe("0.25")
  })

  it("treats netAmount and fee as raw units, never parseUnits (encoding guard)", () => {
    const a = depositAmounts({
      amountAtomic: units("0"),
      netAmount: "99750000000000000000",
      fee: FEE,
    })
    expect(a.feeAtomic).toBe(250000000000000000n)
    expect(a.netAtomic).toBe(99750000000000000000n)
    // A regression that re-parsed the raw strings would multiply by 10^18.
    expect(a.feeAtomic).not.toBe(parseUnits(FEE, 18))
    expect(a.netAtomic).not.toBe(parseUnits("99750000000000000000", 18))
  })

  it("reads a 6-decimal row's raw amounts in that row's units", () => {
    const swept = depositAmounts(
      { amountAtomic: "99900000", netAmount: "99900000", fee: "100000" },
      6,
    )
    expect(swept.netDisplay).toBe("99.9")
    expect(swept.feeDisplay).toBe("0.1")
    expect(swept.grossDisplay).toBe("100")
    const pending = depositAmounts({ amountAtomic: "100000000", fee: "100000" }, 6)
    expect(pending.grossAtomic).toBe(100_000_000n)
    expect(pending.netDisplay).toBe("99.9")
  })

  it("reads a pending deposit funded in a 6-decimal token at the row's 18", () => {
    const a = depositAmounts({ amountAtomic: "100000000", tokenDecimals: 6, fee: FEE })
    expect(a.grossAtomic).toBe(BigInt(units("100")))
    expect(a.netAtomic).toBe(BigInt(units("99.75")))
  })

  it("clamps net to zero for a sub-fee pending amount", () => {
    const a = depositAmounts({ amountAtomic: units("0.07"), fee: FEE })
    expect(a.netAtomic).toBe(0n)
  })

  it("yields zero net when the amount exactly equals the fee", () => {
    const a = depositAmounts({ amountAtomic: units("0.25"), fee: FEE })
    expect(a.netAtomic).toBe(0n)
  })

  it("falls back to net = gross when the fee is unknown (pending)", () => {
    const a = depositAmounts({ amountAtomic: units("100") })
    expect(a.feeKnown).toBe(false)
    expect(a.netAtomic).toBe(100000000000000000000n)
    expect(a.grossAtomic).toBe(100000000000000000000n)
  })

  it("falls back to net = netAmount when the fee is unknown (claimed)", () => {
    const a = depositAmounts({ amountAtomic: units("99.75"), netAmount: "99750000000000000000" })
    expect(a.feeKnown).toBe(false)
    expect(a.netAtomic).toBe(99750000000000000000n)
    expect(a.grossAtomic).toBe(99750000000000000000n)
  })

  it("reconciles the displayed 2dp strings (gross - fee = net)", () => {
    const a = depositAmounts({ amountAtomic: units("100"), fee: FEE })
    expect((Number(a.grossDisplay) - Number(a.feeDisplay)).toFixed(2)).toBe(
      Number(a.netDisplay).toFixed(2),
    )
  })
})
