// @vitest-environment node
import { describe, expect, it } from "vitest"
import { USD_PRICE_DECIMALS, type Lookup } from "@obsidion/front-core/headless"
import { fmt } from "../../../src/fmt"
import { assetFigure } from "../../../src/format"
import copy from "../../../src/withdraw/investWithdraw.copy"
import quoteCopy from "../../../src/withdraw/withdrawQuote.copy"
import {
  investFigures,
  investWithdrawFee,
  investWithdrawMax,
  investWithdrawTransition,
  selectInvestFasterCovers,
  selectInvestReviewRequoted,
  selectInvestWithdrawLines,
  selectInvestWithdrawProblem,
  selectInvestWithdrawRequest,
  type InvestWithdrawQuote,
  type InvestWithdrawState,
} from "../../../src/flows/withdraw/investWithdraw"

const E18 = 10n ** 18n
const CAP = 3n * E18
const QUOTE: InvestWithdrawQuote = {
  amount: E18,
  networkFee: 30n,
  relayerFloor: 27n,
  protocolFee: 70n,
  proverTip: 0n,
  receives: E18 - 100n,
}

describe("investWithdrawMax", () => {
  it.each([
    ["all the units held", E18, E18],
    ["the limit per withdrawal, of a larger balance", 5n * E18, CAP],
    ["nothing until the units are read", undefined, undefined],
  ])("takes %s", (_name, units, max) => {
    expect(investWithdrawMax(units, CAP)).toBe(max)
  })
})

describe("investWithdrawFee", () => {
  it("counts the network fee, the protocol fee and the Faster tip", () => {
    expect(investWithdrawFee({ networkFee: 30n, protocolFee: 70n, proverTip: 5n })).toBe(105n)
  })
})

describe("selectInvestWithdrawRequest", () => {
  const TO = "0x7777777777777777777777777777777777777777"
  const request = (
    amount: bigint | undefined,
    units: bigint | undefined,
    recipient: string | null,
  ) =>
    selectInvestWithdrawRequest({ asset: "eth", amount, units, cap: CAP, recipient, proverTip: 5n })

  it.each([
    ["an amount within the balance and the limit", request(E18, 2n * E18, TO), E18],
    ["the whole balance", request(2n * E18, 2n * E18, TO), 2n * E18],
    ["the limit, of a larger balance", request(CAP, 5n * E18, TO), CAP],
    ["nothing typed", request(undefined, E18, TO), undefined],
    ["zero", request(0n, E18, TO), undefined],
    ["more than the balance", request(2n * E18, E18, TO), undefined],
    ["a balance not read yet", request(E18, undefined, TO), undefined],
    ["more than one withdrawal takes", request(CAP + 1n, 5n * E18, TO), undefined],
    ["an address screening has not cleared", request(E18, 2n * E18, null), undefined],
  ])("prices %s", (_name, read, amount) => {
    expect(read).toEqual(
      amount === undefined ? undefined : { asset: "eth", amount, recipient: TO, proverTip: 5n },
    )
  })
})

describe("selectInvestFasterCovers", () => {
  const answered: Lookup<InvestWithdrawQuote> = { status: "answered", value: QUOTE }
  const left = (fees: bigint): Lookup<InvestWithdrawQuote> => ({
    status: "failed",
    error: fees,
  })
  const feesOf = (error: unknown) => (typeof error === "bigint" ? error : undefined)
  // QUOTE's network fee and protocol fee come to 100.
  it.each<
    [
      string,
      bigint | undefined,
      Lookup<InvestWithdrawQuote>,
      bigint | undefined,
      boolean | undefined,
    ]
  >([
    ["an amount over the fees and the tip", 151n, answered, 50n, true],
    ["an amount the fees and the tip use up", 150n, answered, 50n, false],
    ["the fees a refused quote named, and the tip", 150n, left(90n), 50n, true],
    ["a refused quote's fees that leave no room for the tip", 140n, left(90n), 50n, false],
    [
      "a refusal that names no fees",
      150n,
      { status: "failed", error: new Error("x") },
      50n,
      undefined,
    ],
    ["a quote on its way", 150n, { status: "waiting", late: false }, 50n, undefined],
    ["no amount typed", undefined, answered, 50n, undefined],
    ["no offer", 150n, answered, undefined, undefined],
  ])("reads %s", (_name, amount, quote, tip, covers) => {
    expect(selectInvestFasterCovers(amount, quote, feesOf, tip)).toBe(covers)
  })
})

describe("selectInvestWithdrawProblem", () => {
  const answered: Lookup<InvestWithdrawQuote> = { status: "answered", value: QUOTE }
  const failed: Lookup<InvestWithdrawQuote> = { status: "failed", error: new Error("reverted") }
  const noTips = () => undefined
  const problem = (
    amount: bigint | undefined,
    units: bigint | undefined,
    quote: Lookup<InvestWithdrawQuote> = answered,
    tipsOf: (error: unknown) => bigint | undefined = noTips,
  ) => selectInvestWithdrawProblem({ amount, units, cap: CAP }, quote, tipsOf)

  it.each([
    ["an amount the balance and the limit cover", problem(E18, 2n * E18), undefined],
    ["no amount typed", problem(undefined, E18, failed), undefined],
    ["more than the balance holds", problem(2n * E18, E18), { kind: "overspent" }],
    ["more than one withdrawal takes", problem(CAP + 1n, 5n * E18), { kind: "limit" }],
    ["a balance not read yet", problem(CAP + 1n, undefined), { kind: "limit" }],
    ["fees that leave nothing", problem(50n, E18, failed, () => 100n), { kind: "fee", fee: 100n }],
    ["a quote that failed", problem(E18, E18, failed), { kind: "unquoted" }],
    ["a quote on its way", problem(E18, E18, { status: "waiting", late: false }), undefined],
  ])("reads %s", (_name, read, expected) => {
    expect(read).toEqual(expected)
  })
})

describe("investFigures", () => {
  it("writes an amount beside its worth once the price is read", () => {
    const usd = 2_000n * 10n ** BigInt(USD_PRICE_DECIMALS)
    const { figure, priced } = investFigures("ETH", 18, { usd })
    expect(figure(E18 / 4n)).toBe(assetFigure(E18 / 4n, 18, "ETH"))
    expect(priced(E18 / 4n)).toBe(fmt(copy.priced, { amount: figure(E18 / 4n), usd: "$500.00" }))
  })

  it("writes the figure alone while the price is unread, and no figure for an unknown amount", () => {
    const { figure, priced } = investFigures("ETH", 18, undefined)
    expect(priced(E18 / 4n)).toBe(figure(E18 / 4n))
    expect(figure(undefined)).toBe(copy.noFigure)
  })
})

describe("selectInvestWithdrawLines", () => {
  const TO = "0x7777777777777777777777777777777777777777"
  const figures = {
    figure: (atomic: bigint | undefined) => (atomic === undefined ? "--" : `${atomic} ETH`),
    priced: (atomic: bigint | undefined) => (atomic === undefined ? "--" : `${atomic} ETH ($)`),
  }
  const lines = (over: Partial<Parameters<typeof selectInvestWithdrawLines>[0]> = {}) =>
    selectInvestWithdrawLines({
      address: TO,
      screening: { status: "compliant", late: false },
      typedError: undefined,
      problem: undefined,
      quoted: undefined,
      units: 5n,
      cap: 9n,
      symbol: "ETH",
      figures,
      ...over,
    })

  it.each<
    [string, Partial<Parameters<typeof selectInvestWithdrawLines>[0]>, string | undefined, boolean]
  >([
    ["nothing for a cleared address", {}, undefined, false],
    [
      "nothing before an address is typed",
      { address: " ", screening: undefined },
      undefined,
      false,
    ],
    ["an address that is not one", { address: "0x12" }, copy.address.invalid, false],
    [
      "a blocked address",
      { screening: { status: "blocked", late: false } },
      copy.address.blocked,
      false,
    ],
    [
      "a check in progress",
      { screening: { status: "screening", late: false } },
      copy.address.checking,
      false,
    ],
    [
      "a check past its wait as unchecked",
      { screening: { status: "screening", late: true } },
      copy.address.unchecked,
      true,
    ],
    [
      "a check that failed as unchecked",
      { screening: { status: "error", late: false } },
      copy.address.unchecked,
      true,
    ],
  ])("says %s under the address", (_name, over, line, failed) => {
    const read = lines(over)
    expect(read.addressLine).toBe(line)
    expect(read.screenFailed).toBe(failed)
  })

  it.each<[string, Partial<Parameters<typeof selectInvestWithdrawLines>[0]>, string | undefined]>([
    ["nothing for an amount that fits", {}, undefined],
    ["the typed amount's error first", { typedError: "Bad", problem: { kind: "limit" } }, "Bad"],
    [
      "the balance when overspent",
      { problem: { kind: "overspent" } },
      fmt(copy.overspent, { available: "5 ETH" }),
    ],
    [
      "the limit per withdrawal",
      { problem: { kind: "limit" } },
      fmt(copy.limit, { limit: "9 ETH" }),
    ],
    [
      "the fee the amount must pass",
      { problem: { kind: "fee", fee: 3n } },
      fmt(copy.feeNotCovered, { fee: "3 ETH" }),
    ],
    ["a fee over the amount with no figure", { problem: { kind: "fee" } }, copy.feeOverAmount],
    [
      "a quote that failed",
      { problem: { kind: "unquoted" } },
      fmt(copy.unquoted, { symbol: "ETH" }),
    ],
  ])("says %s about the amount", (_name, over, line) => {
    expect(lines(over).problemLine).toBe(line)
  })

  it("prices every fee and what arrives, noting the protocol fee", () => {
    const read = lines({ quoted: { ...QUOTE, proverTip: 5n } })
    expect(read.fee).toEqual({
      label: copy.fee,
      value: figures.priced(105n),
      note: fmt(quoteCopy.protocolFee, { fee: figures.priced(70n) }),
    })
    expect(read.receives).toEqual({ label: copy.receives, value: figures.priced(QUOTE.receives) })
  })

  it("writes no figure and no note before a quote", () => {
    const read = lines()
    expect(read.fee).toEqual({ label: copy.fee, value: figures.priced(undefined) })
    expect(read.receives.value).toBe(figures.priced(undefined))
  })
})

describe("selectInvestReviewRequoted", () => {
  it.each<[string, boolean | undefined, bigint, boolean | undefined, boolean]>([
    ["a burn stopped on a moved quote", true, 0n, undefined, true],
    ["a frozen tip the fresh fees no longer leave room for", undefined, 5n, false, true],
    ["a frozen tip that still fits", undefined, 5n, true, false],
    ["a frozen tip while the fresh quote is out", undefined, 5n, undefined, false],
    ["no tip, whatever the fees", undefined, 0n, false, false],
  ])("says the fees went up for %s: %s", (_name, requoted, tip, covers, said) => {
    expect(selectInvestReviewRequoted(requoted, tip, covers)).toBe(said)
  })
})

describe("investWithdrawTransition", () => {
  const form: InvestWithdrawState = { phase: "form" }
  const review: InvestWithdrawState = { phase: "review" }
  const working: InvestWithdrawState = { phase: "working" }

  it("walks the form to the review to the burn, and back from the review", () => {
    expect(investWithdrawTransition(form, { type: "review" })).toEqual(review)
    expect(investWithdrawTransition(review, { type: "back" })).toEqual(form)
    expect(investWithdrawTransition(review, { type: "confirm" })).toEqual(working)
  })

  it("returns a burn that did not go out to the review, saying when the fees rose", () => {
    expect(investWithdrawTransition(working, { type: "stopped" })).toEqual(review)
    expect(investWithdrawTransition(working, { type: "stopped", requoted: true })).toEqual({
      phase: "review",
      requoted: true,
    })
    // A fresh review of the new quote drops the notice.
    expect(
      investWithdrawTransition({ phase: "review", requoted: true }, { type: "confirm" }),
    ).toEqual(working)
  })

  it.each([
    [form, { type: "confirm" }],
    [form, { type: "back" }],
    [working, { type: "review" }],
    [working, { type: "back" }],
    [review, { type: "stopped" }],
  ] as const)("ignores an event its step does not take: %o on %o", (state, event) => {
    expect(investWithdrawTransition(state, event)).toBe(state)
  })
})
