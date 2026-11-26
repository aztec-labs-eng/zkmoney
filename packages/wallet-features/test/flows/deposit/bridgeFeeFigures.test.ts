import { describe, expect, it } from "vitest"
import type { BridgeInQuote } from "@obsidion/front-core/headless"
import { bridgeDepositFee, bridgeRefusedFee } from "../../../src/flows/deposit/bridgeFeeFigures"

describe("bridgeRefusedFee", () => {
  // Across: "Bridge amount 3000000 is too low to cover bridge fees 3313944".
  const refused = { amount: 3_000_000n, fee: 3_313_944n }
  const base = {
    refused,
    typed: 3_000_000n,
    output: 3_000_000n,
    exactOutput: false,
    dollars: true,
    inDecimals: 6,
    outDecimals: 18,
    symbol: "USDC",
    depositFee: "0.4",
  }
  const rate = {
    inputAmount: 1n * 10n ** 18n,
    fee: 0n,
    outputAmount: 3000n * 10n ** 18n,
  } as BridgeInQuote

  it.each([
    ["a dollar coin's whole fee in dollars", {}, "$3.71"],
    [
      "an exact output's whole fee at the landing coin",
      { exactOutput: true, output: 3n * 10n ** 18n },
      "$3.71",
    ],
    [
      "another coin's whole fee at the last quote's rate",
      { dollars: false, inDecimals: 18, typed: 10n ** 15n, symbol: "ETH", rate },
      "$3.71",
    ],
    [
      "another coin's bridge fee in that coin without a quote",
      { dollars: false, inDecimals: 18, typed: 10n ** 15n, symbol: "ETH" },
      "0.0011 ETH",
    ],
    ["nothing without a refusal", { refused: undefined }, undefined],
    ["nothing for a zero amount", { refused: { amount: 0n, fee: 1n } }, undefined],
    ["nothing before an amount is typed", { typed: undefined }, undefined],
  ])("names %s", (_, over, figure) => {
    expect(bridgeRefusedFee({ ...base, ...over })).toBe(figure)
  })
})

describe("bridgeDepositFee", () => {
  const dai = { symbol: "DAI", decimals: 18 }
  const { arriving, needed } = bridgeDepositFee(dai, "0.4")

  it.each([
    [
      "the landing less the deposit fee",
      2_660_000_000_000_000_000n,
      2_260_000_000_000_000_000n,
      "2.26",
    ],
    ["nothing when the landing does not cover the fee", 300_000_000_000_000_000n, 0n, "0"],
  ])("reaches the private funds with %s", (_, landed, atomic, amount) => {
    expect(arriving(landed)).toEqual({ atomic, amount, symbol: "DAI" })
  })

  it("asks to land the target plus the deposit fee", () => {
    expect(needed(2_220_000_000_000_000_000n)).toBe(2_620_000_000_000_000_000n)
  })
})
