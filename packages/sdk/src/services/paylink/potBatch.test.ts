import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  estimatePotBatch,
  estimatePotPush,
  maxInlinePotPushes,
  maxPotPushes,
  planPotPushBatches,
  potFrameProblem,
} from "./potBatch.js"
import { newPotProposal } from "./potSigning.js"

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
    const small = newPotProposal("close", 3, { shares: ones(3) })
    expect(maxInlinePotPushes(small, { memberCount: 3, sponsored: true })).toBe(3)
    const large = newPotProposal("close", 10, { shares: ones(10) })
    const inline = maxInlinePotPushes(large, { memberCount: 10, sponsored: true })
    expect(inline).toBeGreaterThan(0)
    expect(inline).toBeLessThan(10)
    expect(maxInlinePotPushes(large, { memberCount: 10, sponsored: false })).toBe(10)
  })

  it("sizes a sponsored push batch under the DA cap", () => {
    const n = maxPotPushes({ memberCount: 10, sponsored: true })
    expect(n).toBe(4)
    expect(estimatePotPush([0, 1, 2, 3], { memberCount: 10, sponsored: true }).fits).toBe(true)
    expect(estimatePotPush([0, 1, 2, 3, 4], { memberCount: 10, sponsored: true }).problem).toMatch(
      /DA gas/,
    )
    expect(maxPotPushes({ memberCount: 10, sponsored: false })).toBe(10)
  })

  it.each([
    [2, true],
    [3, false],
  ])("fits a savings move with %i broadcasts in the FPC's five calls: %s", (broadcasts, fits) => {
    const move = newPotProposal("savings-out", 2, {
      savings: {
        l1Executor: EthAddress.fromString(`0x${"ab".padStart(40, "0")}`),
        userPayloadHash: Fr.random(),
        amount: 1n,
        meta: [Fr.ZERO],
      },
    })
    const est = estimatePotBatch(move, { memberCount: 2, sponsored: true, broadcasts })
    expect(est.calls).toBe(3 + broadcasts)
    expect(est.fits).toBe(fits)
    if (!fits) expect(est.problem).toMatch(/sponsored calls/)
  })

  it("never runs a savings setting", () => {
    const est = estimatePotBatch(
      newPotProposal("savings-setting", 2, { setting: { on: true, seq: 1 } }),
      {
        memberCount: 2,
        sponsored: false,
      },
    )
    expect(est.fits).toBe(false)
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
