import { describe, expect, it } from "vitest"
import { tokenAmount, type SipaDeposit } from "@obsidion/front-core/headless"
import {
  depositGrossFigure,
  depositRowAmount,
  withdrawalHeroAmount,
} from "../../../src/flows/activity/activityRows"
import { assetFigure, usdFigure } from "../../../src/format"

const E16 = 10n ** 16n

const deposit = (phase: SipaDeposit["phase"], extra: Partial<SipaDeposit> = {}): SipaDeposit =>
  ({
    sipaAddress: `0x${"11".repeat(20)}`,
    recipientL2Address: `0x${"0a".repeat(32)}`,
    amountAtomic: (18n * 10n ** 18n).toString(),
    tokenSymbol: "DAI",
    phase,
    startTime: 1,
    ...extra,
  } as SipaDeposit)

const ETH = { tokenAddress: "0x0000000000000000000000000000000000000000" } as const
const ETH_GROSS = "0.123456789"
const ethAtomic = (123456789n * 10n ** 9n).toString()

describe("depositRowAmount", () => {
  it("credits what landed, a registration's tag price taken off", () => {
    const registered = deposit("claimed", {
      netAmount: (75n * E16).toString(),
      fee: (425n * E16).toString(),
    })
    expect(depositRowAmount(registered, false)).toBe("+$0.75")
  })

  it("credits no net on a deposit that never reaches L2, and shows its gross unsigned", () => {
    const refunded = deposit("recovered", { netAmount: (75n * E16).toString() })
    expect(depositRowAmount(refunded, false)).toBe(depositGrossFigure(refunded, "row"))
  })

  it("shows an ETH deposit's gross, trimmed", () => {
    const eth = deposit("funded", { ...ETH, amountAtomic: ethAtomic })
    expect(depositRowAmount(eth, false)).toBe(depositGrossFigure(eth, "row"))
  })

  it("reads an investing asset's deposit in the asset's units, never as dollars", () => {
    const E14 = 10n ** 14n
    const eth = (atomic: bigint) => assetFigure(atomic, 18, "ETH")
    const swept = deposit("claimed", { netAmount: (4999n * E14).toString(), fee: `${E14}` })
    expect(depositRowAmount(swept, false, 18, "ETH")).toBe(`+${eth(4999n * E14)}`)
    // The detail sheet shows every digit; a row trims them.
    const long = deposit("funded", { amountAtomic: ethAtomic })
    expect(depositGrossFigure(long, "full", 18, "ETH")).toContain(ETH_GROSS)
    expect(depositRowAmount(long, false, 18, "ETH")).toBe(eth(BigInt(ethAtomic)))
  })
})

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

describe("depositGrossFigure", () => {
  it("shows a stable in dollars and ETH in ETH, trimmed only on a row", () => {
    expect(depositGrossFigure(deposit("funded"))).toBe(usdFigure("18"))
    const eth = deposit("funded", { ...ETH, amountAtomic: ethAtomic })
    expect(depositGrossFigure(eth)).toContain(ETH_GROSS)
    expect(depositGrossFigure(eth)).toBe(depositGrossFigure(eth, "full", 18, "ETH"))
    expect(depositGrossFigure(eth, "row")).toContain(tokenAmount(ETH_GROSS))
    expect(depositGrossFigure(eth, "row")).not.toBe(depositGrossFigure(eth))
  })
})
