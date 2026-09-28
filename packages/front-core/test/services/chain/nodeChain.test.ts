import { describe, expect, it } from "vitest"

import {
  ChainMismatchError,
  judgeChainTips,
  rawLag,
} from "../../../src/core/services/chain/nodeChain"

const tips = (checkpointed: number, proven: number) => ({
  checkpointed: { checkpoint: { number: checkpointed } },
  proven: { checkpoint: { number: proven } },
})
const l1 = (pending: number, proven: number, prunable = false) => ({
  pendingCheckpoint: pending,
  provenCheckpoint: proven,
  effectivePendingCheckpoint: prunable ? proven : pending,
})

describe("judgeChainTips", () => {
  const judge = (node: ReturnType<typeof tips>, obs: ReturnType<typeof l1>) =>
    judgeChainTips({ node, l1: obs, lagThreshold: 3 })

  it("level tips are ok; a lag at the threshold is behind; below it is ok", () => {
    expect(judge(tips(10, 8), l1(10, 8))).toEqual({ kind: "ok" })
    expect(judge(tips(10, 8), l1(14, 8))).toEqual({ kind: "behind", checkpoints: 4 })
    expect(judge(tips(10, 8), l1(13, 8))).toEqual({ kind: "behind", checkpoints: 3 })
    expect(judge(tips(10, 8), l1(12, 8))).toEqual({ kind: "ok" })
  })

  it("ahead on either axis refuses, checkpointed first; behind on proven only is ok", () => {
    expect(judge(tips(11, 8), l1(10, 8))).toEqual({
      kind: "ahead",
      field: "checkpointed",
      expected: 10,
      got: 11,
    })
    expect(judge(tips(10, 9), l1(10, 8))).toEqual({
      kind: "ahead",
      field: "proven",
      expected: 8,
      got: 9,
    })
    expect(judge(tips(11, 9), l1(10, 8))).toMatchObject({ kind: "ahead", field: "checkpointed" })
    expect(judge(tips(10, 5), l1(10, 8))).toEqual({ kind: "ok" })
  })

  it("a due prune moves the effective pending to proven for behind, not for ahead", () => {
    expect(judge(tips(10, 10), l1(14, 10, true))).toEqual({ kind: "ok" })
    expect(judge(tips(14, 10), l1(14, 10, true))).toEqual({ kind: "ok" })
    expect(judge(tips(15, 10), l1(14, 10, true))).toMatchObject({
      kind: "ahead",
      field: "checkpointed",
    })
  })
})

describe("rawLag", () => {
  it("measures by the raw pending checkpoint whatever the prune prediction says", () => {
    expect(rawLag(tips(10, 8), l1(14, 8, true), 3)).toBe(true)
    expect(rawLag(tips(10, 8), l1(14, 8, false), 3)).toBe(true)
    expect(rawLag(tips(12, 8), l1(14, 8), 3)).toBe(false)
  })
})

describe("ChainMismatchError", () => {
  it("carries the field and survives instanceof", () => {
    const err = new ChainMismatchError({ field: "proven", expected: 8, got: 9 })
    expect(err).toBeInstanceOf(ChainMismatchError)
    expect(err.field).toBe("proven")
    expect(err.message).toContain("proven")
  })
})
