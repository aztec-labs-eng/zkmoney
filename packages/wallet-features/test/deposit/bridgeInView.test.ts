import { describe, expect, it } from "vitest"
import type { BridgeInRecord } from "@obsidion/front-core/headless"
import {
  bridgeInCoinFigure,
  bridgeInInvested,
  bridgeInLandingSymbol,
  bridgeInPaid,
  bridgeInPhase,
} from "../../src/deposit/bridgeInView"

const pays = { payee: "bob", requestId: "r" }

describe("a bridge-in's status", () => {
  it.each([
    [{ status: "signing" }, false, "bridging", false],
    [{ status: "pending", pays }, false, "bridging", false],
    [{ status: "filled" }, false, "arriving", false],
    [{ status: "filled" }, true, "arrived", false],
    // A payment lands at the payee's address: nothing here waits on this wallet's deposits.
    [{ status: "filled", pays }, false, "arriving", true],
    [{ status: "filled", pays }, true, "arriving", true],
    [{ status: "expired", pays }, false, "failed", false],
    [{ status: "failed" }, false, "failed", false],
  ] as const)("%o, landed %s: %s", (record, landed, phase, paid) => {
    const status = record as Pick<BridgeInRecord, "status" | "pays">
    expect(bridgeInPhase(status, landed)).toBe(phase)
    expect(bridgeInPaid(status)).toBe(paid)
  })
})

describe("what a bridge-in lands as", () => {
  it.each([
    ["WETH", "ETH", true, "0.0998 ETH"],
    ["ETH", "ETH", true, "0.0998 ETH"],
    ["USDC", "USDC", false, undefined],
  ] as const)("%s lands as %s, in Investments %s", (outputSymbol, symbol, invested, figure) => {
    const record = { outputSymbol, outputAmount: "99800000000000000", outputDecimals: 18 }
    expect(bridgeInLandingSymbol(record)).toBe(symbol)
    expect(bridgeInInvested(record)).toBe(invested)
    expect(bridgeInCoinFigure(record)).toBe(figure)
  })
})
