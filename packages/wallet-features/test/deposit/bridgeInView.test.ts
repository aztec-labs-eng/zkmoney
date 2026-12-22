import { describe, expect, it } from "vitest"
import type { BridgeInRecord } from "@obsidion/front-core/headless"
import {
  bridgeInCoinFigure,
  bridgeInInvested,
  bridgeInLandingSymbol,
  bridgeLandsInvested,
  bridgeInPaid,
  bridgeInPhase,
} from "../../src/deposit/bridgeInView"
import { selectAssetUnits } from "../../src/flows/token/assetUnits"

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
    ["WETH", "99800000000000000", "ETH", "0.0998 ETH"],
    ["ETH", "99800000000000000", "ETH", "0.0998 ETH"],
    ["ETH", "99999999999999999", "ETH", "0.09999 ETH"],
    ["USDC", "99800000000000000", "USDC", undefined],
  ] as const)("%s of %s reads as %s", (outputSymbol, outputAmount, symbol, figure) => {
    const record = { outputSymbol, outputAmount, outputDecimals: 18 }
    expect(bridgeInLandingSymbol(record)).toBe(symbol)
    expect(bridgeInCoinFigure(record)).toBe(figure)
  })
})

describe("bridgeInInvested", () => {
  const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" as const
  const investTokens = new Set([WETH.toLowerCase()])

  const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as const

  it.each([
    ["a fill of an investing asset's token, sent or rebuilt, as landing there", WETH, {}, true],
    ["a fill of a Wallet coin as landing in Wallet", USDC, {}, false],
    ["a payment as landing at its payee's address", WETH, { pays }, false],
    ["a record kept before its token was as landing in Wallet", undefined, {}, false],
  ] as const)("names %s", (_, outputToken, more, expected) => {
    expect(bridgeInInvested({ outputToken, ...more }, investTokens)).toBe(expected)
  })

  it("leaves where a fill lands unknown while the investing tokens are unread", () => {
    expect(bridgeInInvested({ outputToken: WETH }, undefined)).toBeUndefined()
    expect(bridgeInInvested({ outputToken: USDC }, undefined)).toBeUndefined()
  })

  it("says nothing can tell where a fill lands once the investing tokens' read failed", () => {
    expect(bridgeInInvested({ outputToken: WETH }, null)).toBeNull()
  })
})

describe("bridgeLandsInvested", () => {
  const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
  const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
  const investTokens = new Set([WETH.toLowerCase()])

  it.each([
    ["a fill of an investing asset's token", WETH, investTokens, true],
    ["a fill of a Wallet coin", USDC, investTokens, false],
    ["a record from before fills were kept", undefined, investTokens, false],
    ["a fill before the investing assets are read", WETH, undefined, false],
  ] as const)("names %s: %s", (_, outputToken, tokens, invested) => {
    expect(bridgeLandsInvested(outputToken, tokens)).toBe(invested)
  })
  it("names a WETH fill invested from the deployment's ETH holding, as a session reads it", () => {
    const holding = {
      id: "eth",
      held: { underlying: WETH, l2Token: "0x00000000000000000000000000000000000000e2" },
    }
    const units = selectAssetUnits(
      { status: "ready", value: [holding], refreshing: false } as never,
      {},
    )
    expect(bridgeLandsInvested(WETH, units?.keys())).toBe(true)
  })
})
