import { describe, expect, it } from "vitest"
import type { L2Tips } from "@aztec/stdlib/block"
import {
  hasBlockMoved,
  isRevertedInclusion,
  tierForAnchor,
  type ReorgTxReceiptLike,
} from "../../../src/core/services/chain/receiptTypes"
import { makeTips, type TipHeights } from "../../__test-helpers__/chainTips"

const receipt = (over: Partial<ReorgTxReceiptLike>): ReorgTxReceiptLike => ({
  status: "proposed",
  ...over,
})

describe("isRevertedInclusion", () => {
  it("is true for a reverted tx at any included or finalized tier", () => {
    for (const status of ["proposed", "checkpointed", "proven", "finalized"]) {
      expect(isRevertedInclusion(receipt({ status, executionResult: "reverted" }))).toBe(true)
    }
  })

  it("is false when the tx is not in a block, even if reverted", () => {
    for (const status of ["pending", "dropped"]) {
      expect(isRevertedInclusion(receipt({ status, executionResult: "reverted" }))).toBe(false)
    }
  })

  it("is false when execution succeeded or the adapter omits the field", () => {
    expect(isRevertedInclusion(receipt({ status: "proposed", executionResult: "success" }))).toBe(
      false,
    )
    expect(isRevertedInclusion(receipt({ status: "finalized" }))).toBe(false)
  })

  it("is false for an unknown status value", () => {
    expect(
      isRevertedInclusion(receipt({ status: "future-tier", executionResult: "reverted" })),
    ).toBe(false)
  })
})

describe("hasBlockMoved", () => {
  it("is true when both block numbers are defined and differ", () => {
    expect(hasBlockMoved({ blockNumber: 42 }, { blockNumber: 43 })).toBe(true)
    expect(hasBlockMoved({ blockNumber: 43 }, { blockNumber: 42 })).toBe(true) // symmetric
  })

  it("is true on a same-height re-inclusion — same number, different hash", () => {
    expect(
      hasBlockMoved(
        { blockNumber: 42, blockHash: "0xold" },
        { blockNumber: 42, blockHash: "0xnew" },
      ),
    ).toBe(true)
  })

  it("is false when number and hash both match", () => {
    expect(
      hasBlockMoved(
        { blockNumber: 42, blockHash: "0xsame" },
        { blockNumber: 42, blockHash: "0xsame" },
      ),
    ).toBe(false)
    expect(hasBlockMoved({ blockNumber: 42 }, { blockNumber: 42 })).toBe(false)
  })

  it("never compares an undefined side", () => {
    expect(hasBlockMoved({}, { blockNumber: 43, blockHash: "0xh" })).toBe(false)
    expect(hasBlockMoved({ blockNumber: 42, blockHash: "0xh" }, {})).toBe(false)
    expect(hasBlockMoved({ blockNumber: 42 }, { blockNumber: 42, blockHash: "0xh" })).toBe(false)
  })
})

describe("tierForAnchor", () => {
  const tips = (over: TipHeights = {}): L2Tips =>
    makeTips({ proposed: 100, checkpointed: 80, proven: 60, finalized: 40, ...over })

  it("returns the highest tier whose tip is at or above the anchor", () => {
    expect(tierForAnchor(tips(), 40)).toBe("finalized")
    expect(tierForAnchor(tips(), 41)).toBe("proven")
    expect(tierForAnchor(tips(), 60)).toBe("proven")
    expect(tierForAnchor(tips(), 61)).toBe("checkpointed")
    expect(tierForAnchor(tips(), 81)).toBe("proposed")
    expect(tierForAnchor(tips(), 100)).toBe("proposed")
  })

  it("returns undefined for an anchor above every tip", () => {
    expect(tierForAnchor(tips(), 101)).toBeUndefined()
  })

  it("skips a missing tier rather than throwing", () => {
    expect(tierForAnchor(tips({ proven: undefined }), 61)).toBe("checkpointed")
    expect(tierForAnchor(tips({ finalized: undefined, proven: undefined }), 40)).toBe("checkpointed")
    expect(tierForAnchor(makeTips({ proposed: 10 }), 5)).toBe("proposed")
    expect(tierForAnchor(makeTips({}), 5)).toBeUndefined()
  })
})
