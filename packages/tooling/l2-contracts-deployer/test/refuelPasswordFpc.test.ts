/**
 * Chain-free half of the PasswordFPC refuel: whether a run owes a refuel, and the fee ceiling the
 * contract holds a refuel to. The chain-bound half is test/fpc/PasswordFPC/refuel.integration.test.ts.
 */
import { describe, expect, it } from "vitest"
import { planRefuel, refuelFeeCap, REFUEL_MAX_FEE } from "../src/fpc/refuelPlan.js"

describe("planRefuel", () => {
  it("skips a reserve at or above the threshold", () => {
    expect(planRefuel(100n, 100n, false)).toEqual({ kind: "skip", balance: 100n })
    expect(planRefuel(500n, 100n, false)).toEqual({ kind: "skip", balance: 500n })
  })

  it("refuels a reserve below the threshold", () => {
    expect(planRefuel(99n, 100n, false)).toEqual({ kind: "refuel", balance: 99n, resume: false })
  })

  it("always consumes a pending claim — the juice behind it is already bridged", () => {
    expect(planRefuel(500n, 100n, true)).toEqual({ kind: "refuel", balance: 500n, resume: true })
  })

  it("never bridges with a zero threshold, so a run that only pays through the FPC leaves it alone", () => {
    expect(planRefuel(0n, 0n, false).kind).toBe("skip")
  })
})

describe("refuelFeeCap", () => {
  it("is the claimed amount when that is under the contract's ceiling", () => {
    expect(refuelFeeCap(10n * 10n ** 18n)).toBe(10n * 10n ** 18n)
  })

  it("is the contract's ceiling for anything larger", () => {
    expect(refuelFeeCap(1000n * 10n ** 18n)).toBe(REFUEL_MAX_FEE)
  })
})
