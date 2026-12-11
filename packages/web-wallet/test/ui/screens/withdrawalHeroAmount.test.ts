// @vitest-environment node
/** A withdrawal's hero states what left the balance: its cost once known, else the burn. */
import { describe, expect, it } from "vitest"
import { withdrawalHeroAmount } from "../../../src/ui/withdraw/WithdrawalDetailModal"

const E16 = 10n ** 16n

describe("withdrawalHeroAmount", () => {
  it("leads with the cost, apart from what comes back, else with the burn", () => {
    expect(withdrawalHeroAmount({ amount: "1.3", tokenDecimals: 18 }, 70n * E16)).toBe("-$0.70")
    expect(withdrawalHeroAmount({ amount: "1.3", tokenDecimals: 18 })).toBe("-$1.30")
    expect(withdrawalHeroAmount({ amount: "120", tokenDecimals: 18 })).toBe("-$120")
  })
})
