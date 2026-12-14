// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Lookup } from "@obsidion/front-core/headless"
import {
  investWithdrawFee,
  investWithdrawMax,
  investWithdrawTransition,
  selectInvestWithdrawProblem,
  type InvestWithdrawQuote,
  type InvestWithdrawState,
} from "../../../src/flows/invest/investWithdraw"

const E18 = 10n ** 18n
const CAP = 3n * E18
const QUOTE: InvestWithdrawQuote = {
  amount: E18,
  networkFee: 30n,
  protocolFee: 70n,
  receives: E18 - 100n,
}

describe("investWithdrawFee", () => {
  it("adds the protocol fee to the network fee", () => {
    expect(investWithdrawFee(QUOTE)).toBe(100n)
    expect(QUOTE.amount - investWithdrawFee(QUOTE)).toBe(QUOTE.receives)
  })
})

describe("investWithdrawMax", () => {
  it.each([
    ["all the units held", E18, E18],
    ["the limit per withdrawal, of a larger balance", 5n * E18, CAP],
    ["nothing until the units are read", undefined, undefined],
  ])("takes %s", (_name, units, max) => {
    expect(investWithdrawMax(units, CAP)).toBe(max)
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
