import { describe, expect, it } from "vitest"
import type { BridgeInQuote, DepositTokenOption, UsdValuation } from "@obsidion/front-core/headless"
import {
  bridgeAdmission,
  bridgeLandingView,
  bridgeMinimum,
  bridgeOwnUnitsFigures,
} from "../../../src/flows/deposit/bridgeChains"
import { bridgeInFigures } from "../../../src/flows/deposit/bridgeInQuoteView"

const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const ZERO = "0x0000000000000000000000000000000000000000"
/** The native coin the ETH deposit address asks for; the sweep wraps it into WETH. */
const ether = {
  address: NATIVE,
  symbol: "ETH",
  decimals: 18,
  settlesIn: WETH,
  swapped: true,
} as DepositTokenOption
const usdc: DepositTokenOption = {
  address: USDC,
  symbol: "USDC",
  decimals: 6,
  settlesIn: USDC,
  swapped: false,
}
const FEE = 270_000_000_000_000n
/** Base ETH to L1 as Across quoted 0.1 ETH. */
const quote = {
  inputAmount: 100_000_000_000_000_000n,
  maxInputAmount: 100_000_000_000_000_000n,
  fee: 171_386_925_577_438n,
  outputAmount: 99_828_613_074_422_562n,
  expectedOutputAmount: 99_828_613_074_422_562n,
  feeUsd: "0.55",
} as BridgeInQuote

describe("bridgeLandingView", () => {
  it.each([
    [
      "ether into Investments, asked for by the zero address and filled as WETH",
      ether,
      [WETH.toLowerCase()],
      {
        investing: true,
        ownUnits: true,
        exactCredit: true,
        output: { token: ZERO, filled: WETH, filledAs: WETH },
      },
    ],
    [
      "ether into Wallet where no investing asset takes WETH",
      ether,
      [],
      {
        investing: false,
        ownUnits: true,
        exactCredit: true,
        output: { token: ZERO, filled: WETH, filledAs: WETH },
      },
    ],
    [
      "a dollar coin into Wallet, asked for and filled as itself",
      usdc,
      [WETH],
      {
        investing: false,
        ownUnits: false,
        exactCredit: true,
        output: { token: USDC, filled: USDC },
      },
    ],
    [
      "a swapped dollar coin, whose credit the market rate decides",
      { ...usdc, settlesIn: DAI, swapped: true } as DepositTokenOption,
      [WETH],
      {
        investing: false,
        ownUnits: false,
        exactCredit: false,
        output: { token: USDC, filled: USDC },
      },
    ],
    [
      "nothing without a landing",
      undefined,
      [WETH],
      { investing: false, ownUnits: false, exactCredit: true },
    ],
  ])("reads %s", (_, landing, investTokens, view) => {
    expect(bridgeLandingView(landing, investTokens)).toEqual(view)
  })
})

describe("a bridge-in of ETH to Investments", () => {
  it.each([
    ["a deposit to Wallet", { fixed: false, investing: false }, 10n ** 18n],
    ["a request's exact amount", { fixed: true, investing: false }, 0n],
    ["a deposit to Investments", { fixed: false, investing: true }, 0n],
  ])("asks a dollar's minimum of %s, or none", (_, o, minimum) => {
    expect(bridgeMinimum({ decimals: 18 }, o)).toBe(minimum)
  })

  /** ETH at $100,000: the 0.1 ETH sent is worth $10,000, over the published limit. */
  const pricey: UsdValuation = {
    source: "test",
    usdPerToken: { numerator: 100_000n, denominator: 1n },
  }

  it.each([
    ["admits", true, undefined],
    ["refuses as public", false, "public"],
  ])("%s a quote over the published limit when investing is %s", (_, investing, problem) => {
    const admission = bridgeAdmission(quote, ether, {
      fixed: false,
      investing,
      depositFeeAtomic: FEE,
      txAmountCap: 300_000_000_000_000_000n,
      inDecimals: 18,
      outDecimals: 18,
      valuation: pricey,
    })
    expect(admission.problem).toBe(problem)
  })

  it("reads its fees and total in ETH, the bridge's cut at the quote's rate", () => {
    const expected = {
      bridge: "0.00017 ETH",
      deposit: "0.00027 ETH",
      whole: "0.00044 ETH",
      total: "0.1 ETH",
    }
    expect(
      bridgeOwnUnitsFigures(quote, {
        fixed: false,
        depositFeeAtomic: FEE,
        landing: ether,
        origin: { symbol: "ETH", decimals: 18 },
      }),
    ).toEqual(expected)
  })
})

describe("bridgeInFigures", () => {
  const usdcQuote = {
    inputAmount: 20_000_000n,
    maxInputAmount: 20_000_000n,
    fee: 500_000n,
    outputAmount: 19_500_000n,
    expectedOutputAmount: 19_500_000n,
  } as BridgeInQuote
  const ethFigures = {
    total: "0.1 ETH",
    whole: "0.00044 ETH",
    bridgeUsd: "0.55",
    parts: { bridge: "0.00017 ETH", deposit: "0.00027 ETH" },
  }

  it.each([
    [
      "ETH in its own units, with its parts",
      quote,
      { dollars: false, ownUnits: true, landing: ether, origin: { symbol: "ETH", decimals: 18 } },
      { shown: "0.00027", atomic: FEE },
      ethFigures,
    ],
    [
      "a dollar coin in dollars",
      usdcQuote,
      { dollars: true, ownUnits: false, landing: usdc, origin: { symbol: "USDC", decimals: 6 } },
      { shown: "0.4", atomic: 400_000n },
      { total: "$20", whole: "$0.90", bridgeUsd: "0.5" },
    ],
    [
      "a dollar coin with no whole fee before the deposit fee is read",
      usdcQuote,
      { dollars: true, ownUnits: false, landing: usdc, origin: { symbol: "USDC", decimals: 6 } },
      undefined,
      { total: "$20", bridgeUsd: "0.5" },
    ],
  ])("shows %s", (_, q, o, depositFee, expected) => {
    expect(bridgeInFigures(q, { fixed: false, ...o, depositFee })).toEqual(expected)
  })
})
