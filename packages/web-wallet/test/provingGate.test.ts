/**
 * The proving gate is what keeps a background SIPA broadcast from making a user's send/withdraw
 * throw `LocalProvingInFlight`: background proofs must not start while a user flow runs, and a
 * user flow must wait out a proof already in flight rather than collide with it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { cancelOperation, makeAbortError, nextOperationId, operationStatus } from "@obsidion/sdk"
import {
  SubmittedTxError,
  type TrackedFlowOptions,
  isFlowCancelled,
  runTrackedFlow,
  runUserFlow,
  trackBackgroundProve,
  userFlowActive,
} from "../src/features/provingGate"

const tracked = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("@obsidion/front-core", () => ({ runTrackedOperation: tracked.run }))

const SEND_ROW = { kind: "send", token: {}, recipient: "0xabc" } as never
const HASH = "0x" + "12".repeat(32)

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (e: Error) => void } {
  let resolve!: () => void
  let reject!: (e: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe("provingGate", () => {
  it("raises the flag synchronously and lowers it when the flow settles", async () => {
    expect(userFlowActive()).toBe(false)
    const gate = deferred()
    const flow = runUserFlow(() => gate.promise)
    // Synchronous: a background prover checking in the same tick must already see the flag.
    expect(userFlowActive()).toBe(true)
    gate.resolve()
    await flow
    expect(userFlowActive()).toBe(false)
  })

  it("lowers the flag when the flow throws", async () => {
    await expect(runUserFlow(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom")
    expect(userFlowActive()).toBe(false)
  })

  it("holds the flag until the last concurrent flow ends", async () => {
    const a = deferred()
    const b = deferred()
    const flowA = runUserFlow(() => a.promise)
    const flowB = runUserFlow(() => b.promise)
    a.resolve()
    await flowA
    expect(userFlowActive()).toBe(true)
    b.resolve()
    await flowB
    expect(userFlowActive()).toBe(false)
  })

  it("makes a user flow wait out an in-flight background proof", async () => {
    const proof = deferred()
    void trackBackgroundProve(() => proof.promise)
    let started = false
    const flow = runUserFlow(async () => {
      started = true
    })
    await Promise.resolve()
    expect(started).toBe(false)
    proof.resolve()
    await flow
    expect(started).toBe(true)
  })

  it("a failed background proof neither fails nor blocks the user flow", async () => {
    const proof = deferred()
    const tracked = trackBackgroundProve(() => proof.promise)
    proof.reject(new Error("proof died"))
    // The failure still belongs to the background caller...
    await expect(tracked).rejects.toThrow("proof died")
    // ...and the user flow sails through.
    await expect(runUserFlow(async () => "ok")).resolves.toBe("ok")
  })
})

describe("runUserFlow with an operation id", () => {
  it("a cancel accepted while waiting out a background proof ends the flow before it starts", async () => {
    const proof = deferred()
    void trackBackgroundProve(() => proof.promise)
    const operationId = nextOperationId("send")
    const flow = vi.fn(async () => "ran")
    const running = runUserFlow(flow, { operationId })
    expect(cancelOperation(operationId)).toBe("aborted")
    proof.resolve()
    await expect(running).rejects.toMatchObject({ name: "AbortError" })
    expect(flow).not.toHaveBeenCalled()
    expect(userFlowActive()).toBe(false)
    expect(operationStatus(operationId).phase).toBe("unknown")
  })

  it("a prework error after an accepted cancel reads as a cancel", async () => {
    const operationId = nextOperationId("send")
    const running = runUserFlow(
      async () => {
        expect(cancelOperation(operationId)).toBe("aborted")
        throw new Error("rpc down")
      },
      { operationId },
    )
    await expect(running).rejects.toMatchObject({ name: "AbortError" })
  })

  it("a confirm that lands after the flow settled answers none", async () => {
    const operationId = nextOperationId("send")
    await runUserFlow(async () => "done", { operationId })
    expect(cancelOperation(operationId)).toBe("none")
  })

  it("a cancel for another id does not stop the flow", async () => {
    const operationId = nextOperationId("send")
    const other = nextOperationId("send")
    const running = runUserFlow(async () => "ok", { operationId })
    expect(cancelOperation(other)).toBe("none")
    await expect(running).resolves.toBe("ok")
  })

  it("a sent-but-unconfirmed error keeps its shape even after a cancel", async () => {
    const operationId = nextOperationId("send")
    const running = runUserFlow(
      async () => {
        cancelOperation(operationId)
        throw new SubmittedTxError(HASH, new Error("timeout"))
      },
      { operationId },
    )
    await expect(running).rejects.toBeInstanceOf(SubmittedTxError)
  })
})

describe("runTrackedFlow", () => {
  const getTxReceipt = vi.fn(async (_hash: unknown) => ({ status: "dropped" }))
  const node = { getTxReceipt } as unknown as TrackedFlowOptions["node"]
  const failed = (fields: Record<string, unknown>) => ({
    success: false,
    phase: "run",
    queueId: "q",
    operationId: "op",
    error: "boom",
    cause: new Error("boom"),
    aborted: false,
    submittedTrackingFailed: false,
    unconfirmed: false,
    ...fields,
  })

  beforeEach(() => {
    tracked.run.mockReset()
    getTxReceipt.mockClear()
  })

  it("without options runs as before and throws the failed outcome's cause", async () => {
    const cause = new Error("prove failed")
    tracked.run.mockResolvedValue(failed({ cause }))
    await expect(runTrackedFlow(SEND_ROW, async () => ({}))).rejects.toBe(cause)
    const [, , opts] = tracked.run.mock.calls[0]
    expect(opts).toEqual({ completeOnReturn: true, discardRowIf: isFlowCancelled })
  })

  it("without an operation id runs as before even when given the node", async () => {
    const cause = new Error("prove failed")
    tracked.run.mockResolvedValue(failed({ cause, unconfirmed: true, txHash: HASH }))
    await expect(runTrackedFlow(SEND_ROW, async () => ({}), { node })).rejects.toBe(cause)
    const [, , opts] = tracked.run.mock.calls[0]
    expect(opts).toEqual({ completeOnReturn: true, discardRowIf: isFlowCancelled })
  })

  it("with options names the operation and reads receipts through the node", async () => {
    tracked.run.mockResolvedValue({ success: true, value: { txHash: HASH } })
    await expect(
      runTrackedFlow(SEND_ROW, async () => ({ txHash: HASH }), { operationId: "op-7", node }),
    ).resolves.toEqual({ txHash: HASH })
    const [, , opts] = tracked.run.mock.calls[0]
    expect(opts).toMatchObject({ completeOnReturn: true, operationId: "op-7" })
    await opts.settlement.readReceipt(HASH)
    expect(getTxReceipt).toHaveBeenCalledTimes(1)
    expect(String(getTxReceipt.mock.calls[0][0])).toBe(HASH)
  })

  it("gives up on a receipt read that never answers, so the runner settles it as unconfirmed", async () => {
    vi.useFakeTimers()
    try {
      tracked.run.mockResolvedValue({ success: true, value: { txHash: HASH } })
      await runTrackedFlow(SEND_ROW, async () => ({ txHash: HASH }), { operationId: "op", node })
      const [, , opts] = tracked.run.mock.calls[0]
      getTxReceipt.mockImplementationOnce(() => new Promise(() => {}))
      const read = opts.settlement.readReceipt(HASH)
      const settled = expect(read).rejects.toThrow(/timed out/)
      await vi.advanceTimersByTimeAsync(20_000)
      await settled
    } finally {
      vi.useRealTimers()
    }
  })

  it("a cancelled outcome throws the abort error even when the flow threw an ordinary error", async () => {
    tracked.run.mockResolvedValue(failed({ aborted: true, cause: new Error("rpc down") }))
    const err = await runTrackedFlow(SEND_ROW, async () => ({}), { operationId: "op", node }).catch(
      (e: unknown) => e,
    )
    expect((err as Error).name).toBe("AbortError")
  })

  it("an unconfirmed outcome throws SubmittedTxError with its hash", async () => {
    tracked.run.mockResolvedValue(failed({ unconfirmed: true, txHash: HASH }))
    const err = await runTrackedFlow(SEND_ROW, async () => ({}), { operationId: "op", node }).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(SubmittedTxError)
    expect((err as SubmittedTxError).txHash).toBe(HASH)
  })

  it("a withdrawal kept open with its hash throws SubmittedTxError", async () => {
    tracked.run.mockResolvedValue(failed({ submittedTrackingFailed: true, txHash: HASH }))
    const err = await runTrackedFlow(SEND_ROW, async () => ({}), { operationId: "op", node }).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(SubmittedTxError)
  })

  it("a retryable failure with a hash throws its cause", async () => {
    const cause = new Error("reverted")
    tracked.run.mockResolvedValue(failed({ txHash: HASH, cause }))
    await expect(
      runTrackedFlow(SEND_ROW, async () => ({}), { operationId: "op", node }),
    ).rejects.toBe(cause)
  })

  it("an abort-shaped cause of a failure that is not a cancel is wrapped so it never reads as one", async () => {
    const cause = new DOMException("The operation was aborted", "AbortError")
    tracked.run.mockResolvedValue(
      failed({ txHash: HASH, cause, error: "The operation was aborted" }),
    )
    const err = await runTrackedFlow(SEND_ROW, async () => ({}), { operationId: "op", node }).catch(
      (e: unknown) => e,
    )
    expect((err as Error).name).toBe("Error")
    expect(isFlowCancelled(err)).toBe(false)
    expect((err as Error).cause).toBe(cause)
  })

  it("a success whose row could not be closed still resolves with the value", async () => {
    tracked.run.mockResolvedValue({
      success: true,
      value: { txHash: HASH },
      trackingError: new Error("disk full"),
    })
    await expect(
      runTrackedFlow(SEND_ROW, async () => ({ txHash: HASH }), { operationId: "op", node }),
    ).resolves.toEqual({ txHash: HASH })
  })
})

describe("isFlowCancelled", () => {
  it("is true for the sdk abort error", () => {
    expect(isFlowCancelled(makeAbortError())).toBe(true)
  })

  it("is true for a closed passkey prompt", () => {
    expect(isFlowCancelled(new DOMException("Prompt closed", "NotAllowedError"))).toBe(true)
    expect(isFlowCancelled(new DOMException("Aborted", "AbortError"))).toBe(true)
  })

  it("is false for any other error", () => {
    expect(isFlowCancelled(new Error("prove failed"))).toBe(false)
    expect(isFlowCancelled(new Error("Cancelled"))).toBe(false)
    expect(isFlowCancelled(new SubmittedTxError(HASH, makeAbortError()))).toBe(false)
    expect(isFlowCancelled(undefined)).toBe(false)
  })
})
