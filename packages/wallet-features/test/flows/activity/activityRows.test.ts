import { describe, expect, it } from "vitest"
import { tokenAmount, type SipaDeposit } from "@obsidion/front-core/headless"
import { depositGrossFigure, depositRowAmount } from "../../../src/flows/activity/activityRows"
import { usdFigure } from "../../../src/format"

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
})

describe("depositGrossFigure", () => {
  it("shows a stable in dollars and ETH in ETH, trimmed only on a row", () => {
    expect(depositGrossFigure(deposit("funded"))).toBe(usdFigure("18"))
    const eth = deposit("funded", { ...ETH, amountAtomic: ethAtomic })
    expect(depositGrossFigure(eth)).toContain(ETH_GROSS)
    expect(depositGrossFigure(eth, "row")).toContain(tokenAmount(ETH_GROSS))
    expect(depositGrossFigure(eth, "row")).not.toBe(depositGrossFigure(eth))
  })
})
