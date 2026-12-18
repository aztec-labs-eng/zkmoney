// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Lookup } from "@obsidion/front-core/headless"
import {
  investWithdrawMax,
  investWithdrawTransition,
  selectInvestFasterCovers,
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
