import { describe, expect, it } from "vitest"
import { tokenName } from "../../../src/features/token/tokenName"

describe("tokenName", () => {
  it("names a listed asset", () => {
    expect(tokenName("DAI")).toBe("Dai")
    expect(tokenName("USDC")).toBe("USD Coin")
  })

  it("names an Oxide L2 symbol by its asset, never OXDAI", () => {
    expect(tokenName("OXDAI")).toBe("Dai")
  })

  it("falls back to the asset symbol for an unlisted token", () => {
    expect(tokenName("WBTC")).toBe("WBTC")
    expect(tokenName("OXWBTC")).toBe("WBTC")
  })
})
