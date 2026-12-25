/**
 * The gross / fee / net split a withdrawal's detail sheet reads off the record. What is pinned is
 * the arithmetic and the encoding of each field, and the two records that carry no split at all:
 * one written without a tip, and one whose whole amount went to the tip.
 */
import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  receivedFigure,
  swapWithdrawalAmounts,
  withdrawalAmounts,
  withdrawalReceived,
} from "../../../src/core/services/bridge/withdrawalAmounts"
import type { MessageOutcome } from "../../../src/engine/withdrawals/withdrawalMessage"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"

const TIP = WITHDRAW_RELAYER_TIP.toString()

describe("what reached the recipient", () => {
  const [FIRST, SECOND, DECIMALS] = [4n, 3n, 18]
  const paid = (payout: bigint): MessageOutcome => ({
    kind: "paid",
    beneficiary: "0x00000000000000000000000000000000000000a1",
    payout: payout.toString(),
    l1TxHash: `0x${"4e".repeat(32)}`,
  })
  const recovered = { ...paid(FIRST), kind: "recovered" } as MessageOutcome
  /** What an older build made of a release: a sum, with no proof of whom it paid. */
  const summed: MessageOutcome = { kind: "unknown", payout: FIRST.toString() }
  /** A burn by its messages' outcomes; one without an outcome is not released. */
  const burn = (
    outcomes: (MessageOutcome | undefined)[],
    phase: WithdrawalRecord["phase"] = "done",
  ) => ({
    phase,
    tokenDecimals: DECIMALS,
    messages: outcomes.map((outcome) => ({ amount: "5", released: !!outcome, outcome })),
  })

  it("adds up what every message paid the recipient", () => {
    const record = burn([paid(FIRST), paid(SECOND)])
    expect(withdrawalReceived(record)).toEqual({ atomic: FIRST + SECOND, decimals: DECIMALS })
    expect(receivedFigure(record)).toEqual(withdrawalReceived(record))
  })

  it.each<[string, MessageOutcome | undefined]>([
    ["is not released", undefined],
    ["has a release nobody read", { kind: "unknown" }],
    ["has only the sum an older build made of its release", summed],
    ["was recovered", recovered],
  ])("is absent while one of several messages %s", (_, outcome) => {
    const record = burn([outcome, paid(SECOND)])
    expect(withdrawalReceived(record)).toBeUndefined()
    expect(receivedFigure(record)).toBeUndefined()
  })

  it.each<[string, MessageOutcome, bigint | undefined]>([
    ["its release paid", paid(FIRST), FIRST],
    ["an older build summed", summed, FIRST],
    ["nobody read", { kind: "unknown" }, undefined],
    ["a recovery took", recovered, undefined],
  ])("names of a finished burn of one what %s: %s", (_, outcome, atomic) => {
    expect(receivedFigure(burn([outcome]))?.atomic).toBe(atomic)
  })

  it.each(["USDC", "USDT"] as const)("reads a %s payout in its own decimals", (output) => {
    const stablecoinPayout = { output, minOut: "0", nonce: `0x${"9c".repeat(32)}` as const }
    const figure = receivedFigure({ ...burn([summed]), stablecoinPayout })
    expect(figure).toEqual({ atomic: FIRST, decimals: 6 })
  })

  it.each<[WithdrawalRecord["phase"], MessageOutcome]>([
    ["recovered", recovered],
    ["recovered", summed],
    ["finalizing_l1", paid(FIRST)],
  ])("names nothing on a %s withdrawal", (phase, outcome) => {
    expect(receivedFigure(burn([outcome], phase))).toBeUndefined()
  })
})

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
    expect(a.tipAtomic).toBe(100000000000000000n)
    expect(a.proverTipAtomic).toBe(0n)
    expect(a.feeAtomic).toBe(a.tipAtomic)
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
    expect(a.tipAtomic).toBe(100000000000000000n)
    // A regression that re-parsed the raw strings would multiply by 10^18.
    expect(a.grossAtomic).not.toBe(parseUnits("120000000000000000000", 18))
    expect(a.tipAtomic).not.toBe(parseUnits(TIP, 18))
  })

  it("reports no fee and net = gross for a record written without a tip", () => {
    const a = withdrawalAmounts({
      tokenDecimals: 18,
      amount: "120",
      rawAmount: parseUnits("120", 18).toString(),
    })

    expect(a.feeKnown).toBe(false)
    expect(a.tipAtomic).toBe(0n)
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
      messages: [{ released: false }],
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
    const messages = [{ released: true, outcome: { kind: "unknown" as const, payout: "99750000" } }]
    expect(swapWithdrawalAmounts({ ...payout, messages })?.estimate?.outDisplay).toBe("99.75")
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

  it("takes the gas share out of the route's input, and reports it with its ETH quote", () => {
    const s = swapWithdrawalAmounts({
      tokenDecimals: 18,
      ...swapRecord,
      swapOutput: "USDC",
      swapDaiForGas: parseUnits("5", 18).toString(),
      swapEstimatedGasOut: parseUnits("0.0016", 18).toString(),
      swapEstimatedOut: "94000000",
      swapOutputDecimals: 6,
    })!

    expect(s.swapInputAtomic).toBe(parseUnits("95", 18))
    expect(s.gas).toEqual({
      daiAtomic: parseUnits("5", 18),
      daiDisplay: "5",
      ethOutDisplay: "0.0016",
    })
    expect(s.estimate?.rate).toBeCloseTo(94 / 95, 10)
    expect(swapWithdrawalAmounts(swapRecord)!.gas).toBeUndefined()
  })

  describe("a payout's gas share", () => {
    const payoutRecord = (delivered?: string) => ({
      tokenDecimals: 18,
      amount: "100.1",
      rawAmount: parseUnits("100.1", 18).toString(),
      relayerTip: TIP,
      messages: [{ released: false }],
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
        recoveryCommitment: `0x${"02".repeat(32)}` as const,
        relayerTip: parseUnits("0.1", 18).toString(),
      },
    }

    it("counts the escrow tip and Across's cut in the fee", () => {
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

  it("reports the fee unknown on a record without the relayer tip", () => {
    const s = swapWithdrawalAmounts({ tokenDecimals: 18, ...swapRecord, relayerTip: undefined })!

    expect(s.feeKnown).toBe(false)
    expect(s.estimate).toBeUndefined()
  })
})
