// @vitest-environment node
import { describe, expect, it } from "vitest"
import { coinFigure, displayDecimals } from "../../src/ui/coinDecimals"

describe("displayDecimals", () => {
  it("shows ETH and BTC coins to 5 places, any case, and the rest to cents", () => {
    for (const s of ["ETH", "weth", "BTC", "WBTC", "cbBTC", "tBTC"])
      expect(displayDecimals(s)).toBe(5)
    for (const s of ["USDC", "DAI", "USDT", "SHIB"]) expect(displayDecimals(s)).toBe(2)
  })
})

describe("coinFigure", () => {
  it("groups a stablecoin to the cent", () => {
    expect(coinFigure("2499.654", "USDC")).toBe("2,499.65 USDC") // slice-check-ignore: a figure, not copy
    expect(coinFigure("2500", "DAI")).toBe("2,500 DAI") // slice-check-ignore: a figure, not copy
    expect(coinFigure("0.001", "USDC")).toBe("<0.01 USDC") // slice-check-ignore: a figure, not copy
  })

  it("shows a fine coin to 5 places, dropping trailing zeros", () => {
    expect(coinFigure("0.0123456", "ETH")).toBe("0.01235 ETH") // slice-check-ignore: a figure, not copy
    expect(coinFigure("1234.5", "WBTC")).toBe("1,234.5 WBTC") // slice-check-ignore: a figure, not copy
    expect(coinFigure("0", "ETH")).toBe("0 ETH") // slice-check-ignore: a figure, not copy
  })

  it("never shows a dust amount of a fine coin as zero", () => {
    expect(coinFigure("0.000001", "ETH")).toBe("<0.00001 ETH") // slice-check-ignore: a figure, not copy
    expect(coinFigure("0.000005", "ETH")).toBe("0.00001 ETH") // slice-check-ignore: a figure, not copy
  })

  it("passes through a figure that is not a number", () => {
    expect(coinFigure("--", "ETH")).toBe("-- ETH") // slice-check-ignore: a figure, not copy
    expect(coinFigure("--", "USDC")).toBe("-- USDC") // slice-check-ignore: a figure, not copy
  })
})
