import { describe, expect, it } from "vitest"
import { tokenAmount, type FeedItem, type SipaDeposit } from "@obsidion/front-core/headless"
import {
  depositGrossFigure,
  depositRowAmount,
  tagPurchaseAmount,
} from "../../../src/flows/activity/activityRows"
import { usdFigure } from "../../../src/format"

const E16 = 10n ** 16n

const deposit = (phase: SipaDeposit["phase"], extra: Partial<SipaDeposit> = {}): SipaDeposit =>
  ({
    sipaAddress: `0x${"11".repeat(20)}`,
    recipientL2Address: `0x${"0a".repeat(32)}`,
    amount: "18",
    tokenSymbol: "DAI",
    phase,
    startTime: 1,
    ...extra,
  } as SipaDeposit)

const ETH = { tokenAddress: "0x0000000000000000000000000000000000000000" } as const

describe("depositRowAmount", () => {
  it("adds back the price a tag purchase row lists, so the two rows net what landed", () => {
    const registered = deposit("claimed", {
      netAmount: (75n * E16).toString(),
      fee: (425n * E16).toString(),
    })
    expect(depositRowAmount(registered, false)).toBe("+$0.75")
    expect(depositRowAmount(registered, false, 18, 375n * E16)).toBe("+$4.50")
  })

  it("credits no net on a deposit that never reaches L2, and shows its gross unsigned", () => {
    const refunded = deposit("recovered", { netAmount: (75n * E16).toString() })
    expect(depositRowAmount(refunded, false)).toBe(depositGrossFigure(refunded, "row"))
  })

  it("shows an ETH deposit's gross, trimmed", () => {
    const eth = deposit("funded", { ...ETH, amount: "0.123456789" })
    expect(depositRowAmount(eth, false)).toBe(depositGrossFigure(eth, "row"))
  })
})

describe("tagPurchaseAmount", () => {
  it("debits the price that the registering deposit's row adds back to its net", () => {
    const purchase = { kind: "tagPurchase", price: 375n * E16 } as Extract<
      FeedItem,
      { kind: "tagPurchase" }
    >
    expect(tagPurchaseAmount(purchase)).toBe("-$3.75")
  })
})

describe("depositGrossFigure", () => {
  it("shows a stable in dollars and ETH in ETH, trimmed only on a row", () => {
    expect(depositGrossFigure(deposit("funded"))).toBe(usdFigure("18"))
    const eth = deposit("funded", { ...ETH, amount: "0.123456789" })
    expect(depositGrossFigure(eth)).toContain(eth.amount)
    expect(depositGrossFigure(eth, "row")).toContain(tokenAmount("0.123456789"))
    expect(depositGrossFigure(eth, "row")).not.toBe(depositGrossFigure(eth))
  })
})
