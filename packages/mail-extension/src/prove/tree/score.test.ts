/** `score.nr`'s own vectors, so a weight or a rule moved on one side fails here. */

import { describe, expect, it } from "vitest"

import { CUR_EUR, CUR_USD, MASK_EUR, MASK_GBP, MASK_USD } from "./constants"
import {
  pick,
  REPEATS_CAP,
  settleCurrency,
  W_ALL_SUM,
  W_EMPH,
  W_IS_MAX,
  W_LABEL,
  W_PAIR_SUM,
  W_REPEATS,
} from "./score"
import { LABEL_BIAS, type CandidateRecord } from "./sweep"

const GBP = 0x474250

const figure = (offset: number, minor: number, label = 0, emph = false): CandidateRecord => ({
  offset,
  minor: BigInt(minor),
  currency: GBP,
  labelBiased: LABEL_BIAS + label,
  emph,
})

describe("pick", () => {
  it("the summing total wins on arithmetic alone", () => {
    const picked = pick([figure(0, 30000), figure(10, 6000), figure(20, 36000)], 36000n)
    expect(picked.amount).toBe(36000n)
    expect(picked.currency).toBe(GBP)
    expect(picked.margin).toBe(W_REPEATS + W_IS_MAX + W_PAIR_SUM + W_ALL_SUM - W_REPEATS)
  })

  it("a labelled remainder loses to the sums at the weight the chain carries", () => {
    const picked = pick(
      [figure(0, 5000, 3), figure(10, 30000), figure(20, 6000), figure(30, 36000)],
      36000n,
    )
    expect(picked.amount).toBe(36000n)
    expect(picked.margin).toBe(W_REPEATS + W_IS_MAX + W_PAIR_SUM - (W_REPEATS + 3 * W_LABEL))
  })

  it("a named payable outranks the sums at the reference weight", () => {
    const set = [figure(0, 5000, 8), figure(10, 30000), figure(20, 6000), figure(30, 36000)]
    expect(pick(set, 36000n).amount).toBe(5000n)
  })

  it("a repeated amount is one operand and not two", () => {
    const picked = pick([figure(0, 18000), figure(10, 18000), figure(20, 36000)], 36000n)
    expect(picked.amount).toBe(18000n)
    expect(picked.margin).toBe(2 * W_REPEATS - (W_REPEATS + W_IS_MAX))
  })

  it("repeats stop at the cap", () => {
    const set = [...Array.from({ length: 5 }, (_, i) => figure(i * 10, 7500)), figure(50, 20000)]
    const picked = pick(set, 20000n)
    expect(picked.amount).toBe(7500n)
    expect(picked.margin).toBe(REPEATS_CAP * W_REPEATS - (W_REPEATS + W_IS_MAX))
  })

  it("the margin is taken against a different amount", () => {
    const picked = pick([figure(0, 7500, 1), figure(10, 7500, 1)], 7500n)
    expect(picked.amount).toBe(7500n)
    expect(picked.margin).toBe(2 * W_REPEATS + W_LABEL + W_IS_MAX)
  })

  it("emphasis is scored", () => {
    const plain = pick([figure(0, 7500)], 7500n)
    const bold = pick([figure(0, 7500, 0, true)], 7500n)
    expect(bold.margin - plain.margin).toBe(W_EMPH)
  })

  it("a tie goes to the earlier figure", () => {
    const set = [figure(0, 7500), figure(10, 7500), figure(20, 7500)]
    expect(pick(set, 7500n).amount).toBe(7500n)
  })

  it("carries the winner's own currency", () => {
    const eur = { ...figure(20, 36000), currency: 0x455552 }
    expect(pick([figure(0, 30000), figure(10, 6000), eur], 36000n).currency).toBe(0x455552)
  })

  it("rejects a maximum the leaves did not fold", () => {
    expect(() => pick([figure(0, 30000), figure(10, 36000)], 30000n)).toThrow(
      "candidate list disagrees with the folded maximum",
    )
  })

  it("rejects an empty set", () => {
    expect(() => pick([], 0n)).toThrow("body carries no currency figure")
  })
})

describe("settleCurrency", () => {
  it("a bare pick takes the one document currency", () => {
    const bare = { ...figure(20, 36000), currency: 0 }
    const picked = pick([figure(0, 30000), figure(10, 6000), bare], 36000n)
    expect(picked.amount).toBe(36000n)
    expect(picked.currency).toBe(0)
    expect(settleCurrency(picked.currency, MASK_EUR)).toBe(CUR_EUR)
  })

  it("a marked pick keeps its mark under another document currency", () => {
    expect(settleCurrency(CUR_USD, MASK_EUR)).toBe(CUR_USD)
    expect(settleCurrency(CUR_USD, MASK_EUR | MASK_USD)).toBe(CUR_USD)
  })

  it("refuses a bare pick under two currencies, or none", () => {
    const refusal = "bare figure under no single document currency"
    expect(() => settleCurrency(0, MASK_EUR | MASK_GBP)).toThrow(refusal)
    expect(() => settleCurrency(0, 0)).toThrow(refusal)
  })
})
