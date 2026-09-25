/** A watched SIPA broadcast is forgotten only once FINALIZED; a dropped one is sent again. */
import { describe, expect, it } from "vitest"
import { TxExecutionResult, TxStatus } from "@aztec/stdlib/tx"
import { broadcastWatchAction } from "../../../src/core/services/transactions/trackSubmission"

describe("broadcastWatchAction", () => {
  const included = (status: TxStatus) => ({ status, executionResult: TxExecutionResult.SUCCESS })

  it("keeps watching every included tier short of FINALIZED", () => {
    for (const tier of [TxStatus.PROPOSED, TxStatus.CHECKPOINTED, TxStatus.PROVEN]) {
      expect(broadcastWatchAction(included(tier))).toBe("wait")
    }
    expect(broadcastWatchAction(included(TxStatus.FINALIZED))).toBe("done")
  })

  it("waits on a reorged broadcast back in the mempool, re-broadcasts a dropped one", () => {
    expect(broadcastWatchAction({ status: TxStatus.PENDING })).toBe("wait")
    expect(broadcastWatchAction({ status: TxStatus.DROPPED })).toBe("rebroadcast")
  })
})
