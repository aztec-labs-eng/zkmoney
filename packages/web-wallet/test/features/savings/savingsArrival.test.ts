/** Where a SIPA deposit lands in Savings: the vault a product deposit row settles in. */
import { describe, expect, it } from "vitest"
import { SHARE } from "@obsidion/front-core"
import type { PositionsRegistry } from "@obsidion/front-core"
import type { PositionHoldings } from "@obsidion/front-core/positions"
import { savingsArrival } from "../../../src/features/savings/savingsView"
import type { DepositTokens } from "../../../src/features/sipa/loadDepositFacts"

const option = (address: string, settlesIn = address) =>
  ({ address, symbol: "T", decimals: 18, icon: "", settlesIn, swapped: false }) as never
const usdc = option("0xusdc")
const susds = option("0xSUSDS")
const tokens: DepositTokens = { options: [usdc, susds], offered: [usdc], settlement: usdc }

const vault = (featureId: string, underlying: string) =>
  ({ kind: "vault", featureId, position: { underlying } }) as never
const registry: PositionsRegistry = {
  positions: [vault("usdc-vault", "0xusdc"), vault("susds-vault", "0xsusds")],
  errors: [],
}
const holdings = (figured: boolean): PositionHoldings => ({
  hydrated: true,
  tokens: [],
  positions: figured
    ? [
        {
          featureId: "susds-vault",
          exitOnly: false,
          figure: {
            sharePrice: 2n * SHARE,
            shareDecimals: 18,
            asset: { symbol: "USDS", decimals: 18 },
            usdPerAsset: SHARE,
            readAt: 1,
          },
        },
      ]
    : [],
})

describe("savingsArrival", () => {
  it("picks the vault a product row settles in, priced once its figure is read", () => {
    expect(savingsArrival(registry, holdings(false), tokens)).toEqual({ token: "0xsusds" })
    expect(savingsArrival(registry, holdings(true), tokens)).toEqual({
      token: "0xsusds",
      sharePrice: 2n * SHARE,
    })
  })

  it("is unknown until read and null when no product row settles in a vault", () => {
    expect(savingsArrival(undefined, holdings(true), tokens)).toBeUndefined()
    expect(savingsArrival(registry, holdings(true), undefined)).toBeUndefined()
    const mainOnly = { ...tokens, options: [usdc] }
    expect(savingsArrival(registry, holdings(true), mainOnly)).toBeNull()
  })
})
