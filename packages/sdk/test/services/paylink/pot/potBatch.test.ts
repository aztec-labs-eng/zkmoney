import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  estimatePotBatch,
  estimatePotCredit,
  estimatePotPush,
  estimatePotPushOut,
  maxInlinePotPushes,
  maxPotCredits,
  maxPotPushes,
  planPotPushBatches,
  potFrameProblem,
} from "../../../../src/services/paylink/pot/potBatch.js"
import { newPotProposal } from "../../../../src/services/paylink/pot/potSigning.js"

// pnpm test src/services/paylink/potBatch.test.ts

const leg = (v: bigint) => ({ to: AztecAddress.fromBigIntUnsafe(v), amount: 10n })
const ones = (n: number) => Array.from({ length: n }, () => 1n)

describe("potBatch", () => {
  it.each([
    [15, null],
    [16, null],
    [17, /17 nullifiers/],
  ])("holds a frame to 16 nullifiers (%i)", (nullifiers, expected) => {
    const problem = potFrameProblem({ fn: "pay", nullifiers, noteHashes: 1, logs: 1, calls: 0 })
    if (expected) expect(problem).toMatch(expected)
    else expect(problem).toBeNull()
  })

  it("holds a frame to 8 calls", () => {
    expect(
      potFrameProblem({ fn: "close", nullifiers: 0, noteHashes: 0, logs: 0, calls: 8 }),
    ).toBeNull()
    expect(
      potFrameProblem({ fn: "close", nullifiers: 0, noteHashes: 0, logs: 0, calls: 9 }),
    ).toMatch(/calls/)
  })

  it("counts a pay's frame: authwit, proposal, supersedes, state and each debit", () => {
    const pay = newPotProposal("pay", 10, {
      legs: [leg(1n)],
      debits: ones(10),
      supersedes: Fr.random(),
    })
    const est = estimatePotBatch(pay, { memberCount: 10, sponsored: true })
    expect(est.frames[0]).toEqual({ fn: "pay", nullifiers: 14, noteHashes: 11, logs: 11, calls: 1 })
    expect(est.calls).toBe(3)
    const self = estimatePotBatch(pay, { memberCount: 10, sponsored: false })
    expect(self.frames[0]!.nullifiers).toBe(13)
    expect(self.calls).toBe(0)
  })

  it("rewrites every roster slot on close, in frames of five", () => {
    const close = newPotProposal("close", 10, { shares: ones(10) })
    const est = estimatePotBatch(close, { memberCount: 10, sponsored: true })
    expect(est.fits).toBe(true)
    expect(est.frames.map((f) => f.fn)).toEqual(["close", "settle_slots", "settle_slots"])
    expect(est.frames[1]).toEqual({
      fn: "settle_slots",
      nullifiers: 5,
      noteHashes: 5,
      logs: 5,
      calls: 0,
    })
    expect(est.calls).toBe(2)
    const small = estimatePotBatch(newPotProposal("close", 3, { shares: ones(3) }), {
      memberCount: 3,
      sponsored: true,
    })
    expect(small.frames).toHaveLength(2)
  })

  it("pays a small pot out inside its close; a large one leaves pushes for later", () => {
    const small = newPotProposal("close", 2, { shares: ones(2) })
    expect(maxInlinePotPushes(small, { memberCount: 2, sponsored: true })).toBe(2)
    const large = newPotProposal("close", 10, { shares: ones(10) })
    const inline = maxInlinePotPushes(large, { memberCount: 10, sponsored: true })
    expect(inline).toBeGreaterThan(0)
    expect(inline).toBeLessThan(10)
    expect(maxInlinePotPushes(large, { memberCount: 10, sponsored: false })).toBe(8)
  })

  it("sizes a sponsored push batch under the DA cap", () => {
    const n = maxPotPushes({ memberCount: 10, sponsored: true })
    expect(n).toBe(3)
    expect(estimatePotPush([0, 1, 2], { memberCount: 10, sponsored: true }).fits).toBe(true)
    expect(estimatePotPush([0, 1, 2, 3], { memberCount: 10, sponsored: true }).problem).toMatch(
      /DA gas/,
    )
  })

  it("sizes a self-paid push batch under the tx's 64 logs", () => {
    expect(maxPotPushes({ memberCount: 10, sponsored: false })).toBe(8)
    expect(
      estimatePotPush([0, 1, 2, 3, 4, 5, 6, 7, 8], { memberCount: 10, sponsored: false }).problem,
    ).toMatch(/67 logs/)
  })

  const out = (amount: bigint) => ({
    l1Executor: EthAddress.fromString(`0x${"ab".padStart(40, "0")}`),
    userPayloadHash: Fr.random(),
    amount,
  })

  it("carries one burn and its two broadcasts in a pay of a pot that saves", () => {
    const pay = newPotProposal("pay", 2, { out: out(10n), debits: [6n, 4n] })
    const est = estimatePotBatch(pay, { memberCount: 2, sponsored: true })
    expect(est.frames[0]!.calls).toBe(1)
    // FPC entrypoint, account call, two broadcasts and the TEE publish.
    expect(est.calls).toBe(5)
    expect(est.fits).toBe(true)
  })

  it("fits a close with an out leg or an inline push for a small roster, never both", () => {
    const small = newPotProposal("close", 3, { shares: ones(3), out: out(5n) })
    expect(estimatePotBatch(small, { memberCount: 3, sponsored: true }).fits).toBe(true)
    const inline = newPotProposal("close", 3, { shares: ones(3) })
    expect(
      estimatePotBatch(inline, { memberCount: 3, sponsored: true, inlinePushOut: true }).fits,
    ).toBe(true)
    expect(
      estimatePotBatch(small, { memberCount: 3, sponsored: true, inlinePushOut: true }).problem,
    ).toMatch(/one burn/)
  })

  it("rewrites every roster slot on sweep too", () => {
    const sweep = newPotProposal("sweep", 10, { shares: [1n, ...Array(9).fill(0n)] })
    const est = estimatePotBatch(sweep, { memberCount: 10, sponsored: false })
    expect(est.frames.filter((f) => f.fn === "settle_slots")).toHaveLength(2)
  })

  it("sends a push_out with no account call, one slot a tx", () => {
    const est = estimatePotPushOut({ memberCount: 10, sponsored: true })
    // push_out, two broadcasts and the TEE publish.
    expect(est.calls).toBe(4)
    expect(est.fits).toBe(true)
    expect(maxPotPushes({ memberCount: 10, sponsored: true, saves: true })).toBe(1)
  })

  it("credits up to four arrivals a call", () => {
    expect(maxPotCredits({ memberCount: 10, sponsored: true })).toBe(4)
    const est = estimatePotCredit([{ memberIndex: 0 }, { memberIndex: 0 }, { memberIndex: 3 }], {
      memberCount: 10,
      sponsored: true,
    })
    expect(est.frames[0]).toEqual({ fn: "credit", nullifiers: 5, noteHashes: 5, logs: 5, calls: 0 })
    expect(est.calls).toBe(1)
    expect(estimatePotCredit([], { memberCount: 2, sponsored: true }).fits).toBe(false)
    expect(
      estimatePotCredit(Array(5).fill({ memberIndex: 0 }), { memberCount: 2, sponsored: true })
        .fits,
    ).toBe(false)
  })

  it("prices the account call only for a signed call", () => {
    const close = newPotProposal("close", 2, { shares: ones(2) })
    const signed = estimatePotBatch(close, { memberCount: 2, sponsored: true })
    const credit = estimatePotCredit([{ memberIndex: 0 }], { memberCount: 2, sponsored: true })
    const push = estimatePotPush([0], { memberCount: 2, sponsored: true })
    expect(signed.calls).toBe(2)
    expect(credit.calls).toBe(1)
    expect(push.calls).toBe(2)
    const unsignedFpc = 1_900 + 32
    expect(credit.daGas).toBe(unsignedFpc + 608 + 632)
  })

  it("folds a credit of four arrivals into a 10-member close of a pot that saves", () => {
    const close = newPotProposal("close", 10, { shares: ones(10) })
    const est = estimatePotBatch(close, {
      memberCount: 10,
      sponsored: true,
      credits: { arrivals: 4, slots: 4 },
    })
    expect(est.fits).toBe(true)
    expect(est.calls).toBe(3)
    expect(est.daGas).toBe(14_252)
    expect(est.frames[0]).toEqual({ fn: "credit", nullifiers: 8, noteHashes: 8, logs: 8, calls: 0 })
    const bare = estimatePotBatch(close, { memberCount: 10, sponsored: true })
    expect(est.daGas - bare.daGas).toBe(608 * 4 + 632 * 4)
  })

  it("refuses a folded credit over four arrivals", () => {
    const close = newPotProposal("close", 10, { shares: ones(10) })
    const est = estimatePotBatch(close, {
      memberCount: 10,
      sponsored: true,
      credits: { arrivals: 5, slots: 2 },
    })
    expect(est.fits).toBe(false)
    expect(est.problem).toMatch(/credit/)
  })

  it("leaves less room for inline pushes when a credit rides the close", () => {
    const close = newPotProposal("close", 10, { shares: ones(10) })
    const bare = maxInlinePotPushes(close, { memberCount: 10, sponsored: true })
    const credited = maxInlinePotPushes(close, {
      memberCount: 10,
      sponsored: true,
      credits: { arrivals: 4, slots: 4 },
    })
    expect(credited).toBeLessThan(bare)
  })

  it("splits credited slots into push batches", () => {
    expect(planPotPushBatches([0n, 5n, 0n, 1n, 2n, 3n], 2)).toEqual([
      [1, 3],
      [4, 5],
    ])
    expect(planPotPushBatches([0n, 0n], 4)).toEqual([])
    expect(() => planPotPushBatches([1n], 0)).toThrow()
  })
})
