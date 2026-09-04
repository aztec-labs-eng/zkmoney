/**
 * The gross / tip / net split a withdrawal's detail sheet reads off the record. What is pinned is
 * the arithmetic and the encoding of each field, plus the two records that carry no split at all:
 * one written without a tip, and one whose whole amount went to the tip.
 */
import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import {
  swapWithdrawalAmounts,
  withdrawalAmounts,
} from "../../../src/core/services/bridge/withdrawalAmounts"

const TIP = WITHDRAW_PROCESSOR_TIP.toString()

describe("withdrawalAmounts", () => {
  it("splits the mined burn amount into the tip and what the recipient receives", () => {
    const a = withdrawalAmounts({
      amount: "120",
      rawAmount: parseUnits("120", 18).toString(),
      processorTip: TIP,
    })

    expect(a.grossAtomic).toBe(120000000000000000000n)
    expect(a.tipAtomic).toBe(100000000000000000n)
    expect(a.netAtomic).toBe(a.grossAtomic - a.tipAtomic)
    expect(a.grossDisplay).toBe("120")
    expect(a.tipDisplay).toBe("0.1")
    expect(a.netDisplay).toBe("119.9")
    expect(a.tipKnown).toBe(true)
  })

  it("takes the gross from the typed amount when no raw amount was recorded", () => {
    const a = withdrawalAmounts({ amount: "36.5", processorTip: TIP })

    expect(a.grossAtomic).toBe(36500000000000000000n)
    expect(a.netAtomic).toBe(36400000000000000000n)
  })

  it("treats rawAmount and processorTip as raw units, never parseUnits (encoding guard)", () => {
    const a = withdrawalAmounts({
      amount: "0",
      rawAmount: "120000000000000000000",
      processorTip: TIP,
    })

    expect(a.grossAtomic).toBe(120000000000000000000n)
    expect(a.tipAtomic).toBe(100000000000000000n)
    // A regression that re-parsed the raw strings would multiply by 10^18.
    expect(a.grossAtomic).not.toBe(parseUnits("120000000000000000000", 18))
    expect(a.tipAtomic).not.toBe(parseUnits(TIP, 18))
  })

  it("reports no tip and net = gross for a record written without one", () => {
    const a = withdrawalAmounts({ amount: "120", rawAmount: parseUnits("120", 18).toString() })

    expect(a.tipKnown).toBe(false)
    expect(a.tipAtomic).toBe(0n)
    expect(a.netAtomic).toBe(a.grossAtomic)
  })

  it("clamps net to zero when the tip takes the whole amount", () => {
    expect(withdrawalAmounts({ amount: "0.1", processorTip: TIP }).netAtomic).toBe(0n)
    expect(withdrawalAmounts({ amount: "0.05", processorTip: TIP }).netAtomic).toBe(0n)
  })

  it("is exact at 18dp (no float drift)", () => {
    expect(withdrawalAmounts({ amount: "10.07", processorTip: TIP }).netAtomic).toBe(
      9970000000000000000n,
    )
  })

  it("never throws on a malformed amount", () => {
    const a = withdrawalAmounts({ amount: "not-a-number", processorTip: TIP })

    expect(a.grossAtomic).toBe(0n)
    expect(a.netAtomic).toBe(0n)
  })
})

describe("swapWithdrawalAmounts", () => {
  const swapRecord = {
    amount: "100.35",
    rawAmount: parseUnits("100.35", 18).toString(),
    processorTip: TIP, // 0.1
    swapOutput: "ETH" as const,
    swapRelayerTip: parseUnits("0.15", 18).toString(),
    swapFpcFundingCut: parseUnits("0.1", 18).toString(),
    swapEstimatedOut: parseUnits("0.5", 18).toString(),
    swapOutputDecimals: 18,
  }

  it("is undefined for a direct withdrawal", () => {
    expect(swapWithdrawalAmounts({ amount: "120", processorTip: TIP })).toBeUndefined()
  })

  it("sums every pre-swap deduction into the fee and swaps the rest", () => {
    const s = swapWithdrawalAmounts(swapRecord)!

    expect(s.feeKnown).toBe(true)
    expect(s.feeAtomic).toBe(parseUnits("0.35", 18))
    expect(s.feeDisplay).toBe("0.35")
    expect(s.swapInputAtomic).toBe(parseUnits("100", 18))
    expect(s.estimate?.outAtomic).toBe(parseUnits("0.5", 18))
    expect(s.estimate?.outDisplay).toBe("0.5")
    expect(s.estimate?.rate).toBeCloseTo(0.005, 10)
  })

  it("carries no estimate when the record has no quote", () => {
    const s = swapWithdrawalAmounts({ ...swapRecord, swapEstimatedOut: undefined })!

    expect(s.feeKnown).toBe(true)
    expect(s.estimate).toBeUndefined()
  })

  it("reports the fee unknown on a record without the FPC cut", () => {
    const s = swapWithdrawalAmounts({ ...swapRecord, swapFpcFundingCut: undefined })!

    expect(s.feeKnown).toBe(false)
    expect(s.estimate).toBeUndefined()
  })
})
