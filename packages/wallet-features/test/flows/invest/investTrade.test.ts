// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Lookup, MoveQuote, MoveRecord, MoveState } from "@obsidion/front-core/headless"
import { fmt } from "../../../src/fmt"
import { assetFigure, usdAtomicFloor } from "../../../src/format"
import {
  investOrderRow,
  selectInvestTradeProblem,
  slippagePercent,
} from "../../../src/flows/invest/investTrade"
import copy from "../../../src/invest/InvestOrders/InvestOrders.copy"

const E18 = 10n ** 18n
const CAP = 3n * E18

describe("selectInvestTradeProblem", () => {
  const answered = { status: "answered", value: {} as MoveQuote } satisfies Lookup<MoveQuote>
  const failed: Lookup<MoveQuote> = { status: "failed", error: new Error("reverted") }
  const noTips = () => undefined
  const problem = (
    amount: bigint | undefined,
    available: bigint | undefined,
    quote: Lookup<MoveQuote> = answered,
    tipsOf: (error: unknown) => bigint | undefined = noTips,
  ) => selectInvestTradeProblem({ amount, available, cap: CAP }, quote, tipsOf)

  it.each([
    ["an amount the balance and the limit cover", problem(E18, 2n * E18), undefined],
    ["no amount typed", problem(undefined, E18, failed), undefined],
    ["more than the balance holds", problem(2n * E18, E18), { kind: "overspent" }],
    ["more than one order takes", problem(CAP + 1n, 5n * E18), { kind: "limit" }],
    [
      "a fee that leaves nothing",
      problem(50n, E18, failed, () => 100n),
      { kind: "fee", fee: 100n },
    ],
    ["a quote that failed", problem(E18, E18, failed), { kind: "unquoted" }],
    ["a quote on its way", problem(E18, E18, { status: "waiting", late: false }), undefined],
  ])("reads %s", (_name, read, expected) => {
    expect(read).toEqual(expected)
  })
})

it("limits nothing while the limit is unread: the burn checks it again", () => {
  const quote: Lookup<MoveQuote> = { status: "waiting", late: false }
  const input = { amount: CAP + 1n, available: 5n * E18, cap: undefined }
  expect(selectInvestTradeProblem(input, quote, () => undefined)).toBeUndefined()
})

describe("slippagePercent", () => {
  it.each([
    [100, "1"],
    [50, "0.5"],
    [125, "1.25"],
    [1000, "10"],
  ])("names %i basis points as %s percent", (bps, percent) => {
    expect(slippagePercent(bps)).toBe(percent)
  })
})

describe("investOrderRow", () => {
  const asset = { symbol: "ETH", decimals: 18 }
  const buy = {
    phase: "burned",
    direction: "in",
    amount: 100n * E18,
    quote: { conversionOut: E18 / 20n },
  } as unknown as MoveRecord
  const row = (state: MoveState, move: MoveRecord = buy) =>
    investOrderRow({ move, state, asset, percent: "1" })

  it("names a running buy by the asset it lands, never as a Savings move", () => {
    expect(row({ kind: "pending" })).toMatchObject({
      side: "buy",
      title: fmt(copy.open.buy, asset),
      detail: copy.usual,
      amount: fmt(copy.credit, { amount: assetFigure(E18 / 20n, 18, "ETH") }),
      spent: usdAtomicFloor(100n * E18),
      open: true,
    })
  })

  it("says a delayed order waits for the price, at the trade's slippage", () => {
    const delayed = row({ kind: "delayed", reason: "relayerDropped", dropped: true })
    expect(delayed).toMatchObject({
      waiting: copy.waiting,
      detail: fmt(copy.waitingBody, { symbol: "ETH", percent: "1" }),
      amount: usdAtomicFloor(100n * E18),
      open: true,
    })
  })

  it("credits a finished sale in dollars", () => {
    const sale = {
      phase: "claimed",
      direction: "out",
      amount: E18 / 20n,
      deposit: { amount: 70n * E18 },
    } as unknown as MoveRecord
    expect(row({ kind: "done" }, sale)).toMatchObject({
      side: "sell",
      title: fmt(copy.done.sell, asset),
      amount: fmt(copy.credit, { amount: usdAtomicFloor(70n * E18) }),
      open: false,
    })
  })
})
