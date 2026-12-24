/**
 * The gross / fee / net split a withdrawal's detail sheet reads off the record. What is pinned is
 * the arithmetic and the encoding of each field, and the two records that carry no split at all:
 * one written with neither a fee nor a tip, and one whose whole amount went to the tip.
 */
import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import {
  offersReleaseTip,
  swapWithdrawalAmounts,
  withdrawalAmounts,
} from "../../../src/core/services/bridge/withdrawalAmounts"

/** The 0.1 relayer tip the record of a burn that offered one carries. */
const TIP = (10n ** 17n).toString()

describe("withdrawalAmounts", () => {
  it("reads a 6-decimal token's record in its own decimals", () => {
    const a = withdrawalAmounts({
      tokenDecimals: 6,
      amount: "120",
      rawAmount: parseUnits("120", 6).toString(),
      relayerTip: parseUnits("0.1", 6).toString(),
    })
    expect(a.grossAtomic).toBe(120_000_000n)
    expect([a.grossDisplay, a.feeDisplay, a.netDisplay]).toEqual(["120", "0.1", "119.9"])
    expect(withdrawalAmounts({ tokenDecimals: 6, amount: "2.5" }).grossAtomic).toBe(2_500_000n)
  })

  it("splits the mined burn amount into the tip and what the recipient receives", () => {
    const a = withdrawalAmounts({
      tokenDecimals: 18,
      amount: "120",
      rawAmount: parseUnits("120", 18).toString(),
      relayerTip: TIP,
    })

    expect(a.grossAtomic).toBe(120000000000000000000n)
    expect(a.proverTipAtomic).toBe(0n)
    expect(a.feeAtomic).toBe(100000000000000000n)
    expect(a.netAtomic).toBe(a.grossAtomic - a.feeAtomic)
    expect(a.grossDisplay).toBe("120")
    expect(a.feeDisplay).toBe("0.1")
    expect(a.netDisplay).toBe("119.9")
    expect(a.feeKnown).toBe(true)
  })

  it("takes the gross from the typed amount when no raw amount was recorded", () => {
    const a = withdrawalAmounts({ tokenDecimals: 18, amount: "36.5", relayerTip: TIP })

    expect(a.grossAtomic).toBe(36500000000000000000n)
    expect(a.netAtomic).toBe(36400000000000000000n)
  })

  it("treats rawAmount and relayerTip as raw units, never parseUnits (encoding guard)", () => {
    const a = withdrawalAmounts({
      tokenDecimals: 18,
      amount: "0",
      rawAmount: "120000000000000000000",
      relayerTip: TIP,
    })

    expect(a.grossAtomic).toBe(120000000000000000000n)
    expect(a.feeAtomic).toBe(100000000000000000n)
    // A regression that re-parsed the raw strings would multiply by 10^18.
    expect(a.grossAtomic).not.toBe(parseUnits("120000000000000000000", 18))
    expect(a.feeAtomic).not.toBe(parseUnits(TIP, 18))
  })

  it("splits a burn that offered no tip on its fee and its speed's price", () => {
    const a = withdrawalAmounts({
      tokenDecimals: 18,
      amount: "120",
      rawAmount: parseUnits("120", 18).toString(),
      withdrawalFee: parseUnits("0.2", 18).toString(),
      proverTip: parseUnits("0.4", 18).toString(),
    })

    expect(a.feeKnown).toBe(true)
    expect(a.withdrawalFeeAtomic).toBe(parseUnits("0.2", 18))
    expect(a.proverTipAtomic).toBe(parseUnits("0.4", 18))
    expect([a.feeDisplay, a.netDisplay]).toEqual(["0.6", "119.4"])
  })

  it("reports no fee and net = gross for a record written with neither a fee nor a tip", () => {
    const a = withdrawalAmounts({
      tokenDecimals: 18,
      amount: "120",
      rawAmount: parseUnits("120", 18).toString(),
    })

    expect(a.feeKnown).toBe(false)
    expect(a.feeAtomic).toBe(0n)
    expect(a.netAtomic).toBe(a.grossAtomic)
  })

  it("adds the prover tip to the relayer tip", () => {
    const a = withdrawalAmounts({
      tokenDecimals: 18,
      amount: "0.71",
      rawAmount: parseUnits("1.81", 18).toString(),
      relayerTip: TIP,
      proverTip: parseUnits("1", 18).toString(),
    })
    expect(a.proverTipAtomic).toBe(parseUnits("1", 18))
    expect(a.feeAtomic).toBe(parseUnits("1.1", 18))
    expect(a.netDisplay).toBe("0.71")

    // A record that offered no prover tip splits on the relayer tip alone.
    expect(
      withdrawalAmounts({
        tokenDecimals: 18,
        amount: "1",
        rawAmount: parseUnits("1", 18).toString(),
        relayerTip: TIP,
      }).proverTipAtomic,
    ).toBe(0n)
  })

  it("adds the executor's fee to the tips", () => {
    const a = withdrawalAmounts({
      tokenDecimals: 18,
      amount: "1.8",
      rawAmount: parseUnits("2", 18).toString(),
      relayerTip: TIP,
      withdrawalFee: parseUnits("0.1", 18).toString(),
    })
    expect(a.withdrawalFeeAtomic).toBe(parseUnits("0.1", 18))
    expect(a.feeAtomic).toBe(parseUnits("0.2", 18))
    expect(a.netDisplay).toBe("1.8")

    // A record without an executor fee splits on the tips alone.
    expect(
      withdrawalAmounts({ tokenDecimals: 18, amount: "1", relayerTip: TIP }).withdrawalFeeAtomic,
    ).toBe(0n)
  })

  it("clamps net to zero when the fee takes the whole amount", () => {
    expect(withdrawalAmounts({ tokenDecimals: 18, amount: "0.1", relayerTip: TIP }).netAtomic).toBe(
      0n,
    )
    expect(
      withdrawalAmounts({ tokenDecimals: 18, amount: "0.05", relayerTip: TIP }).netAtomic,
    ).toBe(0n)
  })

  it("is exact at 18dp (no float drift)", () => {
    expect(
      withdrawalAmounts({ tokenDecimals: 18, amount: "10.07", relayerTip: TIP }).netAtomic,
    ).toBe(9970000000000000000n)
  })

  it("never throws on a malformed amount", () => {
    const a = withdrawalAmounts({ tokenDecimals: 18, amount: "not-a-number", relayerTip: TIP })

    expect(a.grossAtomic).toBe(0n)
    expect(a.netAtomic).toBe(0n)
  })
})

describe("swapWithdrawalAmounts", () => {
  const swapRecord = {
    tokenDecimals: 18,
    amount: "100.25",
    rawAmount: parseUnits("100.25", 18).toString(),
    relayerTip: TIP, // 0.1
    swapOutput: "ETH" as const,
    swapRelayerTip: parseUnits("0.15", 18).toString(),
    swapEstimatedOut: parseUnits("0.5", 18).toString(),
    swapOutputDecimals: 18,
  }

  it("is undefined for a direct withdrawal", () => {
    expect(
      swapWithdrawalAmounts({ tokenDecimals: 18, amount: "120", relayerTip: TIP }),
    ).toBeUndefined()
  })

  it("prices a USDC payout off its quote, then off what arrived, in USDC's decimals", () => {
    const payout = {
      tokenDecimals: 18,
      amount: "100.1",
      rawAmount: parseUnits("100.1", 18).toString(),
      relayerTip: TIP,
      stablecoinPayout: {
        output: "USDC" as const,
        minOut: "99000000",
        nonce: `0x${"9c".repeat(32)}` as const,
        estimatedOut: "99800000",
      },
    }
    const quoted = swapWithdrawalAmounts(payout)!
    expect(quoted.swapInputAtomic).toBe(parseUnits("100", 18))
    expect(quoted.estimate?.outDisplay).toBe("99.8")
    expect(
      swapWithdrawalAmounts({ ...payout, receivedAmount: "99750000" })?.estimate?.outDisplay,
    ).toBe("99.75")
  })

  it("sums every pre-swap deduction into the fee and swaps the rest", () => {
    const s = swapWithdrawalAmounts(swapRecord)!

    expect(s.feeKnown).toBe(true)
    expect(s.feeAtomic).toBe(parseUnits("0.25", 18))
    expect(s.feeDisplay).toBe("0.25")
    expect(s.swapInputAtomic).toBe(parseUnits("100", 18))
    expect(s.estimate?.outAtomic).toBe(parseUnits("0.5", 18))
    expect(s.estimate?.outDisplay).toBe("0.5")
    expect(s.estimate?.rate).toBeCloseTo(0.005, 10)
  })

  describe("a payout's gas share", () => {
    const payoutRecord = (delivered?: string) => ({
      tokenDecimals: 18,
      amount: "100.1",
      rawAmount: parseUnits("100.1", 18).toString(),
      relayerTip: TIP,
      stablecoinPayout: {
        output: "DAI" as const,
        minOut: "0",
        daiForGas: parseUnits("5", 18).toString(),
        nonce: `0x${"9c".repeat(32)}` as const,
        estimatedOut: parseUnits("95", 18).toString(),
        estimatedGasOut: parseUnits("0.0016", 18).toString(),
        ...(delivered === undefined ? {} : { gasDelivered: delivered }),
      },
    })

    it("comes out of the route's input, quoted until the release says what it bought", () => {
      const quoted = swapWithdrawalAmounts(payoutRecord())!
      expect(quoted.swapInputAtomic).toBe(parseUnits("95", 18))
      expect(quoted.estimate?.outDisplay).toBe("95")
      expect(quoted.gas?.ethOutDisplay).toBe("0.0016")
      const paid = swapWithdrawalAmounts(payoutRecord(parseUnits("0.0015", 18).toString()))!
      expect(paid.gas?.ethOutDisplay).toBe("0.0015")
    })

    it("stays in the route when the executor skipped it", () => {
      const skipped = swapWithdrawalAmounts(payoutRecord("0"))!
      expect(skipped.gas).toBeUndefined()
      expect(skipped.swapInputAtomic).toBe(parseUnits("100", 18))
    })
  })

  it("carries no estimate when the record has no quote", () => {
    const s = swapWithdrawalAmounts({
      tokenDecimals: 18,
      ...swapRecord,
      swapEstimatedOut: undefined,
    })!

    expect(s.feeKnown).toBe(true)
    expect(s.estimate).toBeUndefined()
  })

  describe("a bridge-out", () => {
    const bridgeRecord = {
      tokenDecimals: 18,
      amount: "100.25",
      rawAmount: parseUnits("100.25", 18).toString(),
      relayerTip: TIP, // 0.1
      swapOutput: "USDC" as const,
      swapOutputDecimals: 6,
      bridgeOut: {
        provider: "across" as const,
        chainId: 8453,
        chainName: "Base",
        minReceived: "99000000",
        acrossFee: "50000", // 0.05 USDC
        nonce: `0x${"01".repeat(32)}` as const,
        relayerTip: parseUnits("0.1", 18).toString(),
        executor: `0x${"e0".repeat(20)}` as const,
        refundTo: `0x${"5a".repeat(20)}` as const,
      },
    }

    it("counts the release's tip and Across's cut in the fee", () => {
      const s = swapWithdrawalAmounts(bridgeRecord)!
      expect(s.feeAtomic).toBe(parseUnits("0.25", 18))
      expect(s.swapInputAtomic).toBe(parseUnits("100", 18))
    })

    it("estimates at the floor until the fill, then reads what the fill paid", () => {
      expect(swapWithdrawalAmounts(bridgeRecord)!.estimate).toMatchObject({
        outAtomic: 99_000_000n,
        outDecimals: 6,
        outDisplay: "99",
      })
      const filled = swapWithdrawalAmounts({
        ...bridgeRecord,
        bridgeOut: { ...bridgeRecord.bridgeOut, filledAmount: "99800000" },
      })!
      expect(filled.estimate).toMatchObject({ outAtomic: 99_800_000n, outDisplay: "99.8" })
      expect(filled.estimate?.rate).toBeCloseTo(0.998, 10)
    })
  })

  it("reads what an executor swap paid once it lands, and the quote before", () => {
    const executorRecord = {
      tokenDecimals: 18,
      amount: "100",
      rawAmount: parseUnits("100", 18).toString(),
      relayerTip: "0",
      swapOutput: "ETH" as const,
      swapOutputDecimals: 18,
      swapRelayerTip: parseUnits("0.5", 18).toString(),
      swapEstimatedOut: parseUnits("0.03", 18).toString(),
      executorSwap: {
        executor: `0x${"e0".repeat(20)}` as const,
        nonce: `0x${"01".repeat(32)}` as const,
        minOut: parseUnits("0.0294", 18).toString(),
        wethAdapter: `0x${"a5".repeat(20)}` as const,
      },
    }
    expect(swapWithdrawalAmounts(executorRecord)!.estimate?.outDisplay).toBe("0.03")
    const landed = swapWithdrawalAmounts({
      ...executorRecord,
      receivedAmount: parseUnits("0.0302", 18).toString(),
    })!
    expect(landed.estimate?.outDisplay).toBe("0.0302")
  })

  it("reports the fee unknown on a record with neither a fee nor a relayer tip", () => {
    const s = swapWithdrawalAmounts({ tokenDecimals: 18, ...swapRecord, relayerTip: undefined })!

    expect(s.feeKnown).toBe(false)
    expect(s.estimate).toBeUndefined()
  })
})

describe("offersReleaseTip", () => {
  const bridgeOut = {
    provider: "across",
    chainId: 8453,
    chainName: "Base",
    minReceived: "1",
    acrossFee: "1",
    nonce: `0x${"01".repeat(32)}`,
    executor: `0x${"e0".repeat(20)}`,
    refundTo: `0x${"f0".repeat(20)}`,
  } as const

  it.each([
    ["a burn whose payload offers none", {}, false],
    ["a zero tip", { relayerTip: "0", swapRelayerTip: "0" }, false],
    ["a bridge-out that names none", { bridgeOut }, false],
    ["a direct burn's tip", { relayerTip: TIP }, true],
    ["a swapping release's tip", { swapRelayerTip: TIP }, true],
    ["a bridge-out's tip", { bridgeOut: { ...bridgeOut, relayerTip: TIP } }, true],
  ])("reads %s", (_, record, tipped) => {
    expect(offersReleaseTip(record)).toBe(tipped)
  })
})
