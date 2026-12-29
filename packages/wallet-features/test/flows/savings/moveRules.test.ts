import { WalletError } from "@obsidion/core/errors"
import type {
  HoldingLine,
  Lookup,
  SavingsLine,
  SavingsLineFigures,
  SavingsPosition,
} from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import {
  savingsMoveDraft,
  savingsMoveProblems,
  sharesFor,
  type SavingsMoveInput,
} from "../../../src/flows/savings/moveRules"

const ONE = 10n ** 18n

/** 100 shares of a vault of an 18-decimal asset, worth $105. */
const POSITION = { shares: 100n * ONE, value: 105n * ONE, assetDecimals: 18 } as SavingsPosition
const figures = (id: string, position: SavingsPosition | null): SavingsLineFigures =>
  ({
    line: { id, rail: "executor" } as HoldingLine,
    shares: position?.shares,
    position,
  } as SavingsLineFigures)
const VAULT = figures("fea-sky", POSITION)
const SAVINGS: SavingsLine = { lines: [VAULT], hydrated: true, sharesReadAt: new Map() }
/** `VAULT` with its price read: one share redeems 1.05 of its asset. */
const PRICED = {
  ...VAULT,
  price: { sharePrice: (105n * ONE) / 100n, shareDecimals: 18, assetDecimals: 18 },
} as SavingsLineFigures
/** A vault of a 6-decimal asset with no shares held. */
const USDC = { ...figures("fea-usdc", null), price: { assetDecimals: 6 } } as SavingsLineFigures

/** A move in through `VAULT`, whose terms have words, from a Main holding $50. */
const input = (over: Partial<SavingsMoveInput> = {}): SavingsMoveInput => ({
  direction: "in",
  savings: SAVINGS,
  picked: VAULT,
  into: undefined,
  main: 50n * ONE,
  mainCap: undefined,
  sharesCap: undefined,
  terms: { words: {} },
  amount: undefined,
  maxed: false,
  ...over,
})
const OUT = { direction: "out", terms: undefined } as const

type Priced = Lookup<{ amount: bigint }>
const IDLE: Priced = { status: "idle" }
const answered = (amount: bigint): Priced => ({ status: "answered", value: { amount } })
const refused = new WalletError("move.tipsExceedAmount", undefined, { data: { tips: String(ONE) } })

describe("sharesFor", () => {
  it("prices dollars in shares at the position's rate, capping at every share", () => {
    const held = { shares: 100n, value: 105n }
    expect(sharesFor(held, 21n)).toBe(20n)
    expect(sharesFor(held, 105n)).toBe(100n)
    expect(sharesFor(held, 200n)).toBe(100n)
    expect(sharesFor({ shares: 0n, value: 0n }, 5n)).toBe(0n)
  })
})

describe("savingsMoveDraft", () => {
  it.each([
    [
      "stops MAX moving in at Main's public limit, with no fee on top",
      { main: 8000n * ONE, maxed: true },
      { available: 8000n * ONE, max: 5000n * ONE, burn: 5000n * ONE, feeOnTop: false },
    ],
    [
      "stops MAX moving out at the per-burn share maximum",
      { ...OUT, sharesCap: 40n * ONE, maxed: true },
      { available: 105n * ONE, max: 42n * ONE, burn: 40n * ONE, feeOnTop: false },
    ],
    [
      "offers no MAX before Main's balance is read",
      { main: undefined, amount: 20n * ONE },
      { available: undefined, max: undefined, burn: 20n * ONE, feeOnTop: true },
    ],
    [
      "sizes no move out before the shares are priced",
      { ...OUT, picked: figures("fea-sky", null), amount: 20n * ONE },
      { available: undefined, max: undefined, burn: undefined },
    ],
    [
      "quotes a swap in its destination's asset, worth its burn at the source's price",
      { ...OUT, picked: PRICED, into: USDC, terms: { words: {} }, amount: 21n * ONE },
      { burn: 20n * ONE, assetDecimals: 6, swapValue: 21n * ONE },
    ],
    [
      "quotes a move in before its shares are read in the line's asset",
      { picked: USDC, amount: 20n * ONE },
      { burn: 20n * ONE, assetDecimals: 6, swapValue: undefined },
    ],
  ] as const)("%s", (_, over, draft) => {
    expect(savingsMoveDraft(input(over))).toMatchObject(draft)
  })

  it.each([
    ["a burn within the balance into a worded vault", { amount: 20n * ONE }, true],
    ["a move out to Main, which has no terms", { ...OUT, amount: 21n * ONE }, true],
    ["a zero burn", { amount: 0n }, false],
    ["a burn past the balance", { amount: 60n * ONE }, false],
    ["a move into a vault with no words for its terms", { amount: 20n * ONE, terms: {} }, false],
  ] as const)("prices %s", (_, over, priceable) => {
    expect(savingsMoveDraft(input(over)).priceable).toBe(priceable)
  })
})

describe("savingsMoveProblems", () => {
  it.each([
    ["none within every limit", { amount: 20n * ONE }, answered(21n * ONE), []],
    [
      "a vault with no words for its terms, then the shortfall",
      { amount: 60n * ONE, terms: {} },
      IDLE,
      [{ kind: "noTerms" }, { kind: "overspent" }],
    ],
    [
      "the shortfall, then the limit it also breaks",
      { main: 5500n * ONE, amount: 6000n * ONE },
      IDLE,
      [{ kind: "overspent" }, { kind: "limit", limit: "public" }],
    ],
    [
      "the shortfall as this vault's, while another vault holds shares",
      {
        ...OUT,
        savings: { ...SAVINGS, lines: [VAULT, figures("fea-usdc", POSITION)] },
        amount: 200n * ONE,
      },
      IDLE,
      [{ kind: "overVault" }],
    ],
    [
      "the fee on top that takes the quote past Main",
      { amount: 49n * ONE },
      answered(51n * ONE),
      [{ kind: "feeOverspent", amount: 51n * ONE }],
    ],
    [
      "the public limit the fee on top takes the quote past",
      { main: 6000n * ONE, amount: 4990n * ONE },
      answered(5010n * ONE),
      [{ kind: "limit", limit: "public" }],
    ],
    [
      "the per-burn maximum on a move out's shares, then its refused price in dollars",
      { ...OUT, sharesCap: 10n * ONE, amount: 21n * ONE },
      { status: "failed", error: refused },
      [
        { kind: "limit", limit: "protocol" },
        { kind: "price", fee: (105n * ONE) / 100n },
      ],
    ],
  ] as const)("lists %s", (_, over, price, problems) => {
    expect(savingsMoveProblems(input(over), price)).toEqual(problems)
  })
})
