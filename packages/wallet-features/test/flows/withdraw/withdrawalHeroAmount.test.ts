import { describe, expect, it } from "vitest"
import { withdrawalHeroAmount } from "../../../src/flows/withdraw/withdrawalHeroAmount"
import { assetFigure } from "../../../src/format"

const E16 = 10n ** 16n

describe("withdrawalHeroAmount", () => {
  it("leads with the cost, apart from what comes back, else with the burn", () => {
    expect(withdrawalHeroAmount({ amount: "1.3", tokenDecimals: 18 }, 70n * E16)).toBe("-$0.70")
    expect(withdrawalHeroAmount({ amount: "1.3", tokenDecimals: 18 })).toBe("-$1.30")
    expect(withdrawalHeroAmount({ amount: "120", tokenDecimals: 18 })).toBe("-$120")
  })

  it("reads an investing asset's burn in the asset's units", () => {
    const burn = { amount: "0.5", rawAmount: (50n * E16).toString(), tokenDecimals: 18 }
    expect(withdrawalHeroAmount(burn, undefined, "ETH")).toBe(
      `-${assetFigure(50n * E16, 18, "ETH")}`,
    )
    expect(withdrawalHeroAmount(burn, 40n * E16, "ETH")).toBe(
      `-${assetFigure(40n * E16, 18, "ETH")}`,
    )
  })
})
