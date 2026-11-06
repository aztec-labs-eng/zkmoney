/** A move's row and sheet words come from the product that shows its holding. */
import { describe, expect, it } from "vitest"
import type { HoldingValue, YieldValues } from "@obsidion/front-core/holdings"
import type { MoveRecord } from "@obsidion/front-core/moves"
import { fmt } from "../../../src/lib/fmt"
import {
  moveHolding,
  moveStatus,
  moveSummary,
  moveUsd,
  needsRecovery,
} from "../../../src/features/moves/moveView"
import viewCopy from "../../../src/features/moves/moveView.copy"
import { investMoves } from "../../../src/features/invest/investMoves"
import { savingsMoves } from "../../../src/features/savings/savingsMoves"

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

  it("words a move by its product", () => {
    const pending = { kind: "pending" } as const
    const invest = investMoves.copy
    expect(moveStatus(move("fea-token-wbtc", "in", 1n), pending, investMoves)).toBe(
      invest.moving.in,
    )
    expect(moveStatus(move("fea-vault-sky", "in", 1n), pending, savingsMoves)).toBe(
      savingsMoves.copy.moving.in,
    )
    expect(moveSummary("in", 12n * ONE, investMoves)).toBe(
      fmt(invest.summary.in, { amount: "$12.00" }),
    )
    expect(moveSummary("out", 12n * ONE, investMoves)).toBe(invest.summary.out)
    expect(moveSummary("out", 12n * ONE, savingsMoves)).toBe(savingsMoves.copy.summary.out)
  })

  it("names a dropped release and a recovered move in the row's words", () => {
    const dropped = { kind: "delayed", reason: "relayerDropped", dropped: true } as const
    const waiting = { kind: "delayed", reason: "illiquidVault", dropped: false } as const
    expect(needsRecovery(dropped)).toBe(true)
    expect(needsRecovery(waiting)).toBe(false)
    expect(moveStatus(move("fea-vault-sky", "out", 1n), dropped, savingsMoves)).toBe(
      viewCopy.status.needsRecovery,
    )
    expect(moveStatus(move("fea-vault-sky", "out", 1n), { kind: "recovered" }, savingsMoves)).toBe(
      viewCopy.status.recovered,
    )
  })
})
