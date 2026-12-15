// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Lookup, MoveQuote, MoveRecord, MoveState } from "@obsidion/front-core/headless"
import { PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
import { fmt } from "../../../src/fmt"
import { assetFigure, usdAtomicFloor } from "../../../src/format"
import {
  buyCap,
  investOrderRow,
  selectInvestTradeLimits,
  selectInvestTradeProblem,
  selectInvestTradeRequest,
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
    cap: bigint | null = CAP,
  ) => selectInvestTradeProblem({ amount, available, cap: cap ?? undefined }, quote, tipsOf)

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

describe("selectInvestTradeLimits", () => {
  const PUBLIC = BigInt(PUBLIC_TX_LIMIT_USD) * E18
  const limits = (
    side: "buy" | "sell",
    wallet: { read: boolean; atomic: bigint | undefined },
    units: bigint | undefined,
  ) => selectInvestTradeLimits({ side, wallet, walletCap: undefined, units, assetCap: CAP })

  it.each([
    [
      "a buy up to the Wallet's dollars",
      "buy",
      { read: true, atomic: 10n * E18 },
      undefined,
      { available: 10n * E18, cap: PUBLIC, max: 10n * E18 },
    ],
    [
      "a buy past the public limit, held to it",
      "buy",
      { read: true, atomic: PUBLIC + E18 },
      undefined,
      { available: PUBLIC + E18, cap: PUBLIC, max: PUBLIC },
    ],
    [
      "a buy from an empty Wallet",
      "buy",
      { read: true, atomic: undefined },
      undefined,
      { available: 0n, cap: PUBLIC, max: 0n },
    ],
    [
      "a buy before the Wallet is read",
      "buy",
      { read: false, atomic: 10n * E18 },
      undefined,
      { cap: PUBLIC },
    ],
    [
      "a sale up to the units held",
      "sell",
      { read: true, atomic: 0n },
      E18,
      { available: E18, cap: CAP, max: E18 },
    ],
    [
      "a sale past the bridge's limit, held to it",
      "sell",
      { read: true, atomic: 0n },
      5n * E18,
      { available: 5n * E18, cap: CAP, max: CAP },
    ],
    [
      "a sale before the units are read",
      "sell",
      { read: true, atomic: 0n },
      undefined,
      { cap: CAP },
    ],
  ] as const)("%s", (_name, side, wallet, units, expected) => {
    expect(limits(side, wallet, units)).toEqual(expected)
  })
})

describe("selectInvestTradeRequest", () => {
  const LIMITS = { available: 2n * E18, cap: CAP }

  it.each([
    ["an amount within both", E18, LIMITS, { asset: "eth", direction: "out", amount: E18 }],
    ["no amount", undefined, LIMITS, undefined],
    ["a zero amount", 0n, LIMITS, undefined],
    ["more than the source holds", 3n * E18, LIMITS, undefined],
    ["more than the cap", E18, { available: 5n * E18, cap: E18 / 2n }, undefined],
    ["an unread source", E18, { cap: CAP }, undefined],
  ] as const)("%s", (_name, amount, limits, expected) => {
    expect(selectInvestTradeRequest("eth", "sell", amount, limits)).toEqual(expected)
  })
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

describe("buyCap", () => {
  const publicLimit = BigInt(PUBLIC_TX_LIMIT_USD) * E18
  it.each([
    ["the bridge's limit under the public one", publicLimit - 1n, publicLimit - 1n],
    ["the public limit under the bridge's", publicLimit + 1n, publicLimit],
    ["the public limit while the bridge's is unread", undefined, publicLimit],
  ])("takes %s", (_name, cap, most) => {
    expect(buyCap(cap)).toBe(most)
  })
})

describe("investOrderRow", () => {
  const asset = { symbol: "ETH", decimals: 18 }
  const eth = assetFigure(E18 / 20n, 18, "ETH")
  const buy = {
    phase: "burned",
    direction: "in",
    amount: 100n * E18,
    quote: { conversionOut: E18 / 20n },
  } as unknown as MoveRecord
  const row = (state: MoveState, move: MoveRecord = buy) => investOrderRow({ move, state, asset })

  it("estimates what a running buy lands from its quote, never as a credit", () => {
    expect(row({ kind: "pending" })).toEqual({
      side: "buy",
      title: fmt(copy.open.buy, asset),
      detail: copy.usual,
      burned: usdAtomicFloor(100n * E18),
      landed: eth,
      estimate: true,
      amount: fmt(copy.estimate, { amount: eth }),
      open: true,
    })
  })

  it("says only that a dropped order has not run, and shows what it burned", () => {
    const delayed = row({ kind: "delayed", reason: "relayerDropped", dropped: true })
    expect(delayed).toEqual({
      side: "buy",
      title: fmt(copy.open.buy, asset),
      detail: copy.unrun,
      burned: usdAtomicFloor(100n * E18),
      amount: usdAtomicFloor(100n * E18),
      open: true,
    })
  })

  it("credits a finished sale with the dollars its deposit landed", () => {
    const sale = {
      phase: "claimed",
      direction: "out",
      amount: E18 / 20n,
      quote: { conversionOut: 71n * E18 },
      deposit: { amount: 70n * E18 },
    } as unknown as MoveRecord
    expect(row({ kind: "done" }, sale)).toEqual({
      side: "sell",
      title: fmt(copy.done.sell, asset),
      detail: copy.finished,
      burned: eth,
      landed: usdAtomicFloor(70n * E18),
      amount: fmt(copy.credit, { amount: usdAtomicFloor(70n * E18) }),
      open: false,
    })
  })
})
