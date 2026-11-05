/** A move's row and sheet words come from its holding's kind: Savings for yield, Invest for spot. */
import { describe, expect, it } from "vitest"
import type { HoldingValue, YieldValues } from "@obsidion/front-core/holdings"
import type { MoveRecord } from "@obsidion/front-core/moves"
import { fmt } from "../../../src/lib/fmt"
import {
  moveHolding,
  moveStatus,
  moveSummary,
  moveUsd,
} from "../../../src/features/savings/moveView"
import copy from "../../../src/features/savings/moveView.copy"

const ONE = 10n ** 18n
const figure = (sharePrice: bigint, usdPerAsset: bigint, shareDecimals = 18) => ({
  sharePrice,
  shareDecimals,
  asset: { symbol: "T", decimals: shareDecimals },
  usdPerAsset,
  readAt: 1,
})
const value = (featureId: string, kind: HoldingValue["kind"], f: HoldingValue["figure"]) =>
  ({ featureId, kind, name: featureId, exitOnly: false, figure: f } as HoldingValue)
const values = {
  yield: {
    hydrated: true,
    holdings: [value("fea-vault-sky", "yield", figure(ONE, ONE))],
  } as YieldValues,
  spot: [value("fea-token-wbtc", "spot", figure(10n ** 8n, 100_000n * ONE, 8))],
}
const move = (featureId: string, direction: "in" | "out", amount: bigint) =>
  ({ id: "m", featureId, direction, amount, phase: "released", startTime: 1 } as MoveRecord)

describe("moveView", () => {
  it("finds a move's holding among the yield and the spot holdings", () => {
    expect(moveHolding(values, move("fea-token-wbtc", "out", 1n))?.kind).toBe("spot")
    expect(moveHolding(values, move("fea-vault-sky", "in", 1n))?.kind).toBe("yield")
    expect(moveHolding(values, move("fea-vault-gone", "in", 1n))).toBeUndefined()
  })

  it("prices a pending move out of a spot holding at its feed", () => {
    const wbtc = moveHolding(values, move("fea-token-wbtc", "out", 5n * 10n ** 7n))
    expect(moveUsd(move("fea-token-wbtc", "out", 5n * 10n ** 7n), wbtc?.figure)).toBe(50_000n * ONE)
  })

  it("words a move by its holding's kind", () => {
    const pending = { kind: "pending" } as const
    expect(moveStatus(move("fea-token-wbtc", "in", 1n), pending, "spot")).toBe(copy.moving.spot.in)
    expect(moveStatus(move("fea-vault-sky", "in", 1n), pending, "yield")).toBe(copy.moving.yield.in)
    expect(moveSummary("in", 12n * ONE, "spot")).toBe(
      fmt(copy.summary.spot.in, { amount: "$12.00" }),
    )
    expect(moveSummary("out", 12n * ONE, "spot")).toBe(copy.summary.spot.out)
    expect(moveSummary("out", 12n * ONE, "yield")).toBe(copy.summary.yield.out)
  })
})
