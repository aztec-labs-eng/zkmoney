import { describe, expect, it, vi } from "vitest"
import { TxExecutionResult, TxStatus } from "@aztec/stdlib/tx"
import { provingProgress, ProvingStage } from "@obsidion/proving-progress"
import {
  DROPPED_TX_ATTEMPTS,
  sendRetryingDrops,
  TxInFlightError,
} from "../../src/core/services/transactions/trackSubmission"

const hashOf = (n: number) => `0x${n.toString(16).padStart(2, "0").repeat(32)}`
const nodeSaying = (status: TxStatus, executionResult?: TxExecutionResult) => ({
  getTxReceipt: vi.fn(async () => ({ status, executionResult })),
})

/** A send that crosses the submit boundary under `op`, then fails with `failures[i]` or succeeds. */
function sends(failures: (Error | undefined)[]) {
  let n = 0
  return vi.fn(async () => {
    const i = n++
    provingProgress.emitStageStart(ProvingStage.Mining, "op", hashOf(i + 1))
    if (failures[i]) throw failures[i]
  })
}

describe("sendRetryingDrops", () => {
  it("sends again while the node reports the tx dropped, stamping each hash", async () => {
    const send = sends([new Error("dropped"), new Error("dropped")])
    const stamped: string[] = []
    const onResend = vi.fn(async () => {})
    await sendRetryingDrops("op", nodeSaying(TxStatus.DROPPED) as never, send, {
      onSubmitted: (h) => stamped.push(h),
      onResend,
    })
    expect(send).toHaveBeenCalledTimes(3)
    expect(onResend).toHaveBeenCalledTimes(2)
    expect(stamped).toEqual([hashOf(1), hashOf(2), hashOf(3)])
  })

  it("reports the drop, sending nothing more, when the re-send cannot be guarded", async () => {
    const drop = new Error("dropped")
    const send = sends([drop])
    const onResend = vi.fn(async () => {
      throw new Error("QuotaExceededError")
    })
    await expect(
      sendRetryingDrops("op", nodeSaying(TxStatus.DROPPED) as never, send, { onResend }),
    ).rejects.toBe(drop)
    expect(send).toHaveBeenCalledOnce()
  })

  it("reports the drop once the attempts run out", async () => {
    const drop = new Error("dropped")
    const send = sends(Array(DROPPED_TX_ATTEMPTS).fill(drop))
    await expect(sendRetryingDrops("op", nodeSaying(TxStatus.DROPPED) as never, send)).rejects.toBe(
      drop,
    )
    expect(send).toHaveBeenCalledTimes(DROPPED_TX_ATTEMPTS)
  })

  it("does not send again after a failure before submit", async () => {
    const refused = new Error("simulation failed")
    const send = vi.fn(async () => {
      throw refused
    })
    await expect(sendRetryingDrops("op", nodeSaying(TxStatus.DROPPED) as never, send)).rejects.toBe(
      refused,
    )
    expect(send).toHaveBeenCalledOnce()
  })

  it("does not send again after a revert", async () => {
    const reverted = new Error("reverted")
    const send = sends([reverted])
    const node = nodeSaying(TxStatus.PROVEN, TxExecutionResult.REVERTED)
    await expect(sendRetryingDrops("op", node as never, send)).rejects.toBe(reverted)
    expect(send).toHaveBeenCalledOnce()
  })

  it.each([
    ["the node still holds it", nodeSaying(TxStatus.PENDING)],
    [
      "the node cannot be read",
      {
        getTxReceipt: vi.fn(async () => {
          throw new Error("offline")
        }),
      },
    ],
  ])("leaves it to the chain when %s", async (_label, node) => {
    const send = sends([new Error("timeout")])
    const err = await sendRetryingDrops("op", node as never, send).catch((e) => e)
    expect(err).toBeInstanceOf(TxInFlightError)
    expect((err as TxInFlightError).txHash).toBe(hashOf(1))
    expect(send).toHaveBeenCalledOnce()
  })
})
