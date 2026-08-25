// @vitest-environment node
/** Composer rules for a group payout: what is signable, what the six-leg cap refuses, and the
 *  stricter rule a close is held to (money left behind by a close can never be spent again). */
import { describe, expect, it } from "vitest"
import type { GroupPayout } from "@obsidion/core/types"
import {
  composeGroupPayout,
  groupPayoutOf,
  MAX_GROUP_PAYOUT_LEGS,
  validateAgainstBalance,
} from "../src/features/paylink/groupPayout"

const DECIMALS = 6
const usd = (n: number) => BigInt(Math.round(n * 10 ** DECIMALS))
const SALT = `0x${"11".repeat(32)}`

describe("composeGroupPayout", () => {
  it("keeps only the slots with an amount, in ascending roster order", () => {
    const composed = composeGroupPayout(["", "10", "", "5.5"], DECIMALS, usd(100))
    expect(composed.error).toBeUndefined()
    expect(composed.recipients).toEqual([1, 3])
    expect(composed.amounts).toEqual([usd(10), usd(5.5)])
    expect(composed.total).toBe(usd(15.5))
    expect(composed.remainder).toBe(usd(84.5))
  })

  it("treats a zero row as no leg at all", () => {
    const composed = composeGroupPayout(["0", "0.00", "1"], DECIMALS, usd(10))
    expect(composed.recipients).toEqual([2])
  })

  it("refuses an empty composition", () => {
    expect(composeGroupPayout(["", ""], DECIMALS, usd(10)).errorCode).toBe("empty")
  })

  it("refuses unparseable amounts", () => {
    expect(composeGroupPayout(["abc"], DECIMALS, usd(10)).errorCode).toBe("invalid")
    expect(composeGroupPayout(["-5"], DECIMALS, usd(10)).errorCode).toBe("invalid")
  })

  it("refuses more than the group holds", () => {
    const composed = composeGroupPayout(["11"], DECIMALS, usd(10))
    expect(composed.errorCode).toBe("over")
    expect(composed.remainder).toBe(-usd(1))
  })

  it("refuses a seventh leg and names the cap", () => {
    const seven = Array.from({ length: MAX_GROUP_PAYOUT_LEGS + 1 }, () => "1")
    const composed = composeGroupPayout(seven, DECIMALS, usd(100))
    expect(composed.errorCode).toBe("leg-cap")
    expect(composed.error).toContain(String(MAX_GROUP_PAYOUT_LEGS))
    expect(
      composeGroupPayout(seven.slice(0, MAX_GROUP_PAYOUT_LEGS), DECIMALS, usd(100)).error,
    ).toBeUndefined()
  })

  it("lets a payout leave money in the group", () => {
    expect(composeGroupPayout(["1"], DECIMALS, usd(10)).error).toBeUndefined()
  })

  it("refuses a close that leaves a residual, and says how much", () => {
    const composed = composeGroupPayout(["7.6"], DECIMALS, usd(20), { close: true })
    expect(composed.errorCode).toBe("residual")
    expect(composed.error).toContain("$12.4")
  })

  it("accepts a close that drains the group exactly", () => {
    const composed = composeGroupPayout(["12", "8"], DECIMALS, usd(20), { close: true })
    expect(composed.error).toBeUndefined()
    expect(composed.remainder).toBe(0n)
  })
})

describe("groupPayoutOf", () => {
  it("carries the salt and the close flag into the signable proposal", () => {
    const composed = composeGroupPayout(["1", "2"], DECIMALS, usd(3))
    const payout = groupPayoutOf(composed, SALT, true)
    expect(payout).toEqual({
      recipients: [0, 1],
      amounts: [usd(1), usd(2)],
      salt: SALT,
      close: true,
    })
  })
})

describe("validateAgainstBalance", () => {
  const payout = (amounts: bigint[], close = false): GroupPayout => ({
    recipients: amounts.map((_, i) => i),
    amounts,
    salt: SALT,
    close,
  })

  it("passes a payout that still fits", () => {
    expect(validateAgainstBalance(payout([usd(5)]), usd(10), DECIMALS)).toBeUndefined()
  })

  it("catches a balance that dropped below the proposal", () => {
    expect(validateAgainstBalance(payout([usd(15)]), usd(10), DECIMALS)).toContain(
      "more than the group holds",
    )
  })

  it("catches a close that no longer drains the group", () => {
    const refusal = validateAgainstBalance(payout([usd(10)], true), usd(12), DECIMALS)
    expect(refusal).toContain("$2")
    expect(refusal).toContain("strand")
  })

  it("passes a close that still drains it exactly", () => {
    expect(validateAgainstBalance(payout([usd(12)], true), usd(12), DECIMALS)).toBeUndefined()
  })

  it("refuses a proposal with no legs", () => {
    expect(validateAgainstBalance(payout([]), usd(1), DECIMALS)).toContain("at least one member")
  })
})
