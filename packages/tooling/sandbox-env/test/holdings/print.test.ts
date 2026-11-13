// The `holdings` commands' output for a Savings line and an Invest line, over price fixtures.
import type { HoldingPrice } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { balanceLine, dollars, listLine } from "../../scripts/holdings/print"

const SUSDS: HoldingPrice = {
  sharePrice: 1_025n * 10n ** 15n,
  shareDecimals: 18,
  shareSymbol: "sUSDS",
  assetDecimals: 18,
  assetSymbol: "USDS",
  rate: 45n * 10n ** 15n,
  readAt: 0,
}
/** WBTC at its frozen fork price, $69,393.88 a coin. */
const WBTC: HoldingPrice = {
  sharePrice: 10n ** 8n,
  shareDecimals: 8,
  shareSymbol: "WBTC",
  assetDecimals: 8,
  assetSymbol: "WBTC",
  usdPerAsset: 6_939_388n * 10n ** 16n,
  readAt: 0,
}

describe("the holdings output", () => {
  it("prints a Savings line's shares and what they redeem for", () => {
    expect(balanceLine({ id: "fea-sky", kind: "yield" }, 500n * 10n ** 18n, SUSDS)).toBe(
      "fea-sky: 500 sUSDS, worth 512.5 USDS",
    )
  })

  it("prints an Invest line in its own units and in dollars, rounded down to the cent", () => {
    expect(balanceLine({ id: "invest-wbtc", kind: "spot" }, 72_049n, WBTC)).toBe(
      "invest-wbtc: 0.00072049 WBTC, worth $49.99",
    )
  })

  it("lists an Invest line with its price per unit, and a Savings line without one", () => {
    const line = {
      rail: "executor",
      exitOnly: false,
      base: { underlying: "0xda1" },
      held: { underlying: "0xb7c" },
    } as const
    const tokens = { base: { symbol: "DAI", decimals: 18 }, held: { symbol: "WBTC", decimals: 8 } }
    expect(listLine({ ...line, id: "invest-wbtc", kind: "spot" }, tokens, WBTC)).toBe(
      "invest-wbtc: rail executor, base DAI 0xda1, held WBTC 0xb7c, moves in open, $69393.88 per WBTC",
    )
    expect(listLine({ ...line, id: "fea-vault", kind: "yield", exitOnly: true }, tokens)).toBe(
      "fea-vault: rail executor, base DAI 0xda1, held WBTC 0xb7c, moves in closed",
    )
  })

  it("pads the cents and rounds down", () => {
    expect([dollars(5n * 10n ** 16n), dollars(10n ** 18n + 10n ** 16n - 1n)]).toEqual([
      "$0.05",
      "$1.00",
    ])
  })
})
