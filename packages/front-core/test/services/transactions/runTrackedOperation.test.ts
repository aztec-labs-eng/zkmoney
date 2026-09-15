import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { TxExecutionResult, TxStatus } from "@aztec/stdlib/tx"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import {
  PaylinkActionEnum,
  QueueStatus,
  SubmittedPendingRecordPersistError,
  cancelOperation,
  claimOperation,
  currentOperation,
  makeAbortError,
  markSending,
  nextOperationId,
  retireOperation,
  runBeforeSend,
  throwIfAborted,
} from "@obsidion/sdk"
import {
  AccountStorage,
  NetworkStorage,
  TransactionStorage,
  TxLifecycleService,
  runTrackedOperation,
  CANCELLED_BEFORE_SUBMIT,
  SUBMITTED_UNCONFIRMED_ERROR,
  type RunTrackedOperationOptions,
  type TrackedRow,
  type TrackedSettlement,
} from "../../../src/core"
import { TransactionTracker } from "../../../src/core/services/transactions/TransactionTracker"
import { ReorgMonitor } from "../../../src/core/services/coordination/ReorgMonitor"
import { paysRequest } from "../../../src/utils/requestRows"
import { WithdrawalStorage } from "../../../src/core/services/bridge/WithdrawalStorage"
import type { TokenInTxService } from "../../../src/types"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { DeferredSetItemAdapter } from "../../__test-helpers__/DeferredSetItemAdapter"

// ---------------------------------------------------------------------------
// The runner is exercised against the real stores over an in-memory adapter and the real
// operation registry. The flow under `run` is a stub that throws or resolves whatever the
// scenario needs; the assertions are on the persisted row, the tracker entry and the outcome.
// ---------------------------------------------------------------------------

const resetSingletons = () => {
  ;(AccountStorage as unknown as { instance: AccountStorage | null }).instance = null
  ;(TransactionStorage as unknown as { instance: TransactionStorage | null }).instance = null
  ;(NetworkStorage as unknown as { instance: NetworkStorage | null }).instance = null
  ;(TransactionTracker as unknown as { instance: TransactionTracker | null }).instance = null
  ;(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null }).instance = null
  TxLifecycleService.reset()
}

const setup = async (
  adapter: InMemoryStorageAdapter | DeferredSetItemAdapter = new InMemoryStorageAdapter(),
) => {
  resetSingletons()
  AccountStorage.get(adapter)
  const transactions = TransactionStorage.get(adapter)
  const withdrawals = WithdrawalStorage.get(adapter)
  await withdrawals.load()
  const lifecycle = TxLifecycleService.getInstance()
  return { adapter, transactions, withdrawals, lifecycle }
}

const token = (): TokenInTxService => ({
  name: "DAI",
  decimals: 6,
  logo: "https://example.com/dai.png",
  price: 1,
  symbol: "DAI",
  address: "0xtoken",
  amount: 5,
  hasUnknownAmount: false,
})

const sendRow = (): TrackedRow => ({ kind: "send", token: token(), recipient: "0xr", memo: "m" })

const paylinkRow = (): TrackedRow => ({
  kind: "paylink-create",
  row: { action: PaylinkActionEnum.PAY, flavor: "direct", token: token() },
})

const claimRow = (): TrackedRow => ({
  kind: "paylink-claim",
  row: { action: PaylinkActionEnum.CLAIM, flavor: "direct", token: token() },
})

/** Patches the link fields a create flow writes once the sdk prepared the escrow. */
const linkFields = (queueId: string) =>
  TxLifecycleService.getInstance().patchPaylinkSynthRow(queueId, {
    payToEmailSecret: "0xsecret",
    paylink: "https://p/link#frag",
  })

const deferred = <T = void>() => {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

const withdrawRow = (): TrackedRow => ({
  kind: "withdraw",
  record: {
    recipient: "0x1234567890abcdef1234567890abcdef12345678" as Address,
    recipientProvenance: "saved-recipient",
    amount: "1.0",
    tokenSymbol: "DAI",
    phase: "submitting",
    startTime: 1_700_000_000_000,
  },
})

const HASH = "0x" + "ab".repeat(32)

const flush = () => new Promise((r) => setTimeout(r, 0))

// Terminal writes clear `queueId`; the operation id stays on the row for its whole life.
const rowOf = async (operationId: string) =>
  (await TransactionStorage.get().getTransactions()).find((t) => t.operationId === operationId)

const receipt = (status: TxStatus, executionResult?: TxExecutionResult) => ({
  status,
  executionResult,
})

/** The web's options: the runner completes the row and settles failures by evidence. */
const settled = (
  readReceipt: TrackedSettlement["readReceipt"] = async () => receipt(TxStatus.PENDING),
): RunTrackedOperationOptions => ({ completeOnReturn: true, settlement: { readReceipt } })

/** What `sendTx` does right before the node call. */
const startSending = async (operationId: string, txHash = HASH) => {
  markSending(currentOperation()!)
  await runBeforeSend(currentOperation()!, txHash)
  provingProgress.emitStageStart(ProvingStage.Mining, operationId, txHash)
}

describe("runTrackedOperation", () => {
  beforeEach(() => {
    provingProgress.clearOperationContext()
    provingProgress.emitReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    provingProgress.clearOperationContext()
    provingProgress.emitReset()
    TxLifecycleService.reset()
  })

  describe("happy paths", () => {
    it("send: writes the pending row, runs the flow under a live operation, stamps the hash", async () => {
      await setup()
      let seenOp: string | undefined
      const outcome = await runTrackedOperation(sendRow(), async (op) => {
        seenOp = currentOperation()?.operationId
        expect(op.operationId).toBe(seenOp)
        expect((await rowOf(op.operationId))?.detailedStatus).toBe(QueueStatus.PENDING)
        return { txHash: HASH }
      })

      expect(outcome.success).toBe(true)
      if (!outcome.success) return
      expect(outcome.txHash).toBe(HASH)
      expect(outcome.operationId).toBe(seenOp)
      const row = await rowOf(outcome.operationId)
      expect(row).toMatchObject({
        operationId: seenOp,
        txHash: HASH,
        memo: "m",
        detailedStatus: QueueStatus.PENDING,
      })
      expect(currentOperation()).toBeUndefined()
    })

    it("send with completeOnReturn: the row is SUCCESS with the hash", async () => {
      await setup()
      const outcome = await runTrackedOperation(sendRow(), async () => ({ txHash: HASH }), {
        completeOnReturn: true,
      })

      expect(outcome.success).toBe(true)
      if (!outcome.success) return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        txHash: HASH,
        detailedStatus: QueueStatus.SUCCESS,
      })
      expect(TransactionTracker.getInstance().getQueueItem(outcome.queueId)?.status).toBe(
        QueueStatus.SUCCESS,
      )
    })

    it("paylink: the row carries the kind and the hash comes from the returned value", async () => {
      await setup()
      const outcome = await runTrackedOperation(paylinkRow(), async () => ({
        txHash: HASH,
        paylink: "https://p",
      }))

      expect(outcome.success).toBe(true)
      if (!outcome.success) return
      expect(outcome.value.paylink).toBe("https://p")
      expect(await rowOf(outcome.operationId)).toMatchObject({
        kind: "paylink-create",
        txHash: HASH,
      })
    })

    it("withdraw: the seed record is created under a fresh local id and left for the tracker", async () => {
      const { withdrawals } = await setup()
      const outcome = await runTrackedOperation(withdrawRow(), async (op) => {
        expect(withdrawals.get(op.queueId)?.operationId).toBe(op.operationId)
        // No tracker entry and no stage-event route: Mining leaves the seed alone.
        expect(TransactionTracker.getInstance().getQueueItem(op.queueId)).toBeUndefined()
        provingProgress.emitStageStart(ProvingStage.Mining, op.operationId, HASH)
        await flush()
        expect(withdrawals.get(op.queueId)?.l2TxHash).toBeUndefined()
        return { txHash: HASH }
      })

      expect(outcome.success).toBe(true)
      if (!outcome.success) return
      expect(outcome.queueId).toMatch(/^wdraw_/)
      expect(withdrawals.get(outcome.queueId)?.phase).toBe("submitting")
      expect(withdrawals.get(outcome.queueId)?.l2TxHash).toBeUndefined()
    })

    it("paylink-claim: the row carries the claim kind and action, with a tracker entry", async () => {
      await setup()
      const outcome = await runTrackedOperation(claimRow(), async ({ queueId }) => {
        expect(TransactionTracker.getInstance().getQueueItem(queueId)?.status).toBe(
          QueueStatus.PENDING,
        )
        return { txHash: HASH }
      })

      expect(outcome.success).toBe(true)
      if (!outcome.success) return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        kind: "paylink-claim",
        emailPaymentAction: PaylinkActionEnum.CLAIM,
        txHash: HASH,
        detailedStatus: QueueStatus.PENDING,
      })
    })

    it("a Mining event for the live operation stamps MINING + hash before the flow returns", async () => {
      await setup()
      const outcome = await runTrackedOperation(sendRow(), async (op) => {
        provingProgress.emitStageStart(ProvingStage.Mining, op.operationId, HASH)
        return {}
      })

      expect(outcome.success).toBe(true)
      if (!outcome.success) return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.MINING,
        txHash: HASH,
      })
    })

    it("the accepted hash on the operation context fills in when the flow returns none", async () => {
      await setup()
      const outcome = await runTrackedOperation(sendRow(), async () => {
        currentOperation()!.submittedTxHash = HASH
        return {}
      })

      expect(outcome.success).toBe(true)
      if (!outcome.success) return
      expect(outcome.txHash).toBe(HASH)
      expect((await rowOf(outcome.operationId))?.txHash).toBe(HASH)
    })

    it("a Mining event for another operation is ignored", async () => {
      await setup()
      const outcome = await runTrackedOperation(sendRow(), async () => {
        provingProgress.emitStageStart(ProvingStage.Mining, "someone-else", HASH)
        return {}
      })

      expect(outcome.success).toBe(true)
      if (!outcome.success) return
      expect((await rowOf(outcome.operationId))?.txHash).toBe("")
    })
  })

  describe("pre-submit failures", () => {
    it("ambient abort → one CANCELLED write, aborted outcome", async () => {
      await setup()
      const completeSpy = vi.spyOn(TxLifecycleService.getInstance(), "completeTransaction")
      const outcome = await runTrackedOperation(sendRow(), async ({ operationId }) => {
        expect(cancelOperation(operationId)).toBe("aborted")
        throw makeAbortError()
      })

      expect(outcome).toMatchObject({
        success: false,
        phase: "run",
        aborted: true,
        error: "AbortError",
      })
      if (outcome.success || outcome.phase !== "run") return
      expect(completeSpy).toHaveBeenCalledTimes(1)
      expect(completeSpy).toHaveBeenCalledWith(
        outcome.queueId,
        QueueStatus.CANCELLED,
        undefined,
        CANCELLED_BEFORE_SUBMIT,
      )
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.CANCELLED,
        error: CANCELLED_BEFORE_SUBMIT,
      })
    })

    it("paylink row: ambient abort writes CANCELLED and scrubs the link and secret", async () => {
      await setup()
      const outcome = await runTrackedOperation(paylinkRow(), async ({ queueId, operationId }) => {
        await TxLifecycleService.getInstance().patchPaylinkSynthRow(queueId, {
          payToEmailSecret: "0xsecret",
          paylink: "https://p/link#frag",
        })
        cancelOperation(operationId)
        throw makeAbortError()
      })

      expect(outcome).toMatchObject({ success: false, aborted: true })
      if (outcome.success || outcome.phase !== "run") return
      const row = (await rowOf(outcome.operationId)) as Record<string, unknown> | undefined
      expect(row?.detailedStatus).toBe(QueueStatus.CANCELLED)
      expect(row?.paylink).toBeUndefined()
      expect(row?.payToEmailSecret).toBeUndefined()
    })

    it("ambient abort wins over discardRowIf", async () => {
      await setup()
      const discardRowIf = vi.fn(() => true)
      const outcome = await runTrackedOperation(
        sendRow(),
        async ({ operationId }) => {
          cancelOperation(operationId)
          throw makeAbortError()
        },
        { discardRowIf },
      )

      expect(outcome).toMatchObject({ success: false, aborted: true })
      if (outcome.success || outcome.phase !== "run") return
      expect(discardRowIf).not.toHaveBeenCalled()
      expect((await rowOf(outcome.operationId))?.detailedStatus).toBe(QueueStatus.CANCELLED)
    })

    it("discardRowIf removes a hash-less row and closes the tracker entry", async () => {
      await setup()
      const outcome = await runTrackedOperation(
        sendRow(),
        async () => {
          throw new Error("user backed out")
        },
        { discardRowIf: (err) => (err as Error).message === "user backed out" },
      )

      expect(outcome).toMatchObject({ success: false, aborted: true, error: "user backed out" })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toBeUndefined()
      expect(TransactionTracker.getInstance().getQueueItem(outcome.queueId)?.status).toBe(
        QueueStatus.CANCELLED,
      )
    })

    it("discardRowIf leaves a row that already carries a hash and writes FAILED instead", async () => {
      await setup()
      const outcome = await runTrackedOperation(
        sendRow(),
        async (op) => {
          provingProgress.emitStageStart(ProvingStage.Mining, op.operationId, HASH)
          throw new Error("node rejected")
        },
        { discardRowIf: () => true },
      )

      expect(outcome).toMatchObject({ success: false, aborted: false, error: "node rejected" })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.FAILED,
        txHash: HASH,
      })
    })

    it("an AbortError without an ambient abort still writes CANCELLED", async () => {
      await setup()
      const outcome = await runTrackedOperation(sendRow(), async () => {
        throw makeAbortError()
      })

      expect(outcome).toMatchObject({ success: false, aborted: true })
      if (outcome.success || outcome.phase !== "run") return
      expect((await rowOf(outcome.operationId))?.detailedStatus).toBe(QueueStatus.CANCELLED)
    })

    it("a plain error writes FAILED with the message", async () => {
      await setup()
      const outcome = await runTrackedOperation(sendRow(), async () => {
        throw new Error("boom")
      })

      expect(outcome).toMatchObject({ success: false, aborted: false, error: "boom" })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.FAILED,
        error: "boom",
      })
      expect(currentOperation()).toBeUndefined()
    })

    it("withdraw discardRowIf removes the seed record", async () => {
      const { withdrawals } = await setup()
      const outcome = await runTrackedOperation(
        withdrawRow(),
        async () => {
          throw new Error("user backed out")
        },
        { discardRowIf: () => true },
      )

      expect(outcome).toMatchObject({ success: false, aborted: true })
      if (outcome.success || outcome.phase !== "run") return
      expect(withdrawals.get(outcome.queueId)).toBeNull()
    })

    it("a cancel while the flow is parked lands at its next gate", async () => {
      await setup()
      const parked = deferred()
      const answers: string[] = []
      const running = runTrackedOperation(sendRow(), async () => {
        await parked.promise
        throwIfAborted()
        return { txHash: HASH }
      })
      await flush()
      const operationId = currentOperation()!.operationId
      answers.push(cancelOperation(operationId))
      parked.resolve()
      const outcome = await running
      answers.push(cancelOperation(operationId))

      expect(answers).toEqual(["aborted", "none"])
      expect(outcome).toMatchObject({ success: false, aborted: true })
      if (outcome.success || outcome.phase !== "run") return
      expect((await rowOf(outcome.operationId))?.detailedStatus).toBe(QueueStatus.CANCELLED)
    })

    it("withdraw abort removes the seed record", async () => {
      const { withdrawals } = await setup()
      const outcome = await runTrackedOperation(withdrawRow(), async ({ operationId }) => {
        cancelOperation(operationId)
        throw makeAbortError()
      })

      expect(outcome).toMatchObject({ success: false, aborted: true })
      if (outcome.success || outcome.phase !== "run") return
      expect(withdrawals.get(outcome.queueId)).toBeNull()
    })

    it("withdraw failure patches the record to failed", async () => {
      const { withdrawals } = await setup()
      const outcome = await runTrackedOperation(withdrawRow(), async () => {
        throw new Error("burn failed")
      })

      expect(outcome).toMatchObject({ success: false, error: "burn failed" })
      if (outcome.success || outcome.phase !== "run") return
      expect(withdrawals.get(outcome.queueId)).toMatchObject({
        phase: "failed",
        error: "burn failed",
      })
    })
  })

  describe("post-submit failures", () => {
    it("SubmittedPendingRecordPersistError: hash stamped, row left non-terminal", async () => {
      await setup()
      const outcome = await runTrackedOperation(sendRow(), async () => {
        throw new SubmittedPendingRecordPersistError(HASH, new Error("disk"))
      })

      expect(outcome).toMatchObject({
        success: false,
        submittedTrackingFailed: true,
        txHash: HASH,
        error: "Submitted; tracking failed: disk",
      })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        txHash: HASH,
        detailedStatus: QueueStatus.PENDING,
      })
    })

    it("SubmittedPendingRecordPersistError with completeOnReturn still leaves the row open", async () => {
      await setup()
      const outcome = await runTrackedOperation(
        paylinkRow(),
        async ({ queueId }) => {
          await linkFields(queueId)
          throw new SubmittedPendingRecordPersistError(HASH, new Error("disk"))
        },
        { completeOnReturn: true },
      )

      expect(outcome).toMatchObject({ success: false, submittedTrackingFailed: true, txHash: HASH })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        txHash: HASH,
        detailedStatus: QueueStatus.PENDING,
        paylink: "https://p/link#frag",
        payToEmailSecret: "0xsecret",
      })
    })

    it("SubmittedPendingRecordPersistError on a withdraw never closes the record", async () => {
      const { withdrawals } = await setup()
      const outcome = await runTrackedOperation(
        withdrawRow(),
        async () => {
          throw new SubmittedPendingRecordPersistError(HASH, new Error("disk"))
        },
        { completeOnReturn: true },
      )

      expect(outcome).toMatchObject({ success: false, submittedTrackingFailed: true, txHash: HASH })
      if (outcome.success || outcome.phase !== "run") return
      expect(withdrawals.get(outcome.queueId)).toMatchObject({
        phase: "submitting",
        l2TxHash: HASH,
      })
    })

    it("a paylink row keeps its link and secret through a hash-bearing discard", async () => {
      await setup()
      const outcome = await runTrackedOperation(
        paylinkRow(),
        async ({ queueId, operationId }) => {
          await linkFields(queueId)
          provingProgress.emitStageStart(ProvingStage.Mining, operationId, HASH)
          throw new Error("user backed out")
        },
        { discardRowIf: () => true },
      )

      expect(outcome).toMatchObject({ success: false, aborted: false })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.FAILED,
        txHash: HASH,
        paylink: "https://p/link#frag",
        payToEmailSecret: "0xsecret",
      })
    })

    it("a paylink row keeps its link and secret when an abort lands after submit", async () => {
      await setup()
      const outcome = await runTrackedOperation(
        paylinkRow(),
        async ({ queueId, operationId }) => {
          await linkFields(queueId)
          currentOperation()!.submittedTxHash = HASH
          cancelOperation(operationId)
          throw makeAbortError()
        },
        { completeOnReturn: true },
      )

      expect(outcome).toMatchObject({ success: false, aborted: false, txHash: HASH })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.FAILED,
        txHash: HASH,
        paylink: "https://p/link#frag",
        payToEmailSecret: "0xsecret",
      })
    })

    it("SubmittedPendingRecordPersistError on a withdraw stamps the burn hash on the open record", async () => {
      const { withdrawals } = await setup()
      const outcome = await runTrackedOperation(withdrawRow(), async () => {
        throw new SubmittedPendingRecordPersistError(HASH, new Error("disk"))
      })

      expect(outcome).toMatchObject({ success: false, submittedTrackingFailed: true, txHash: HASH })
      if (outcome.success || outcome.phase !== "run") return
      expect(withdrawals.get(outcome.queueId)).toMatchObject({
        phase: "submitting",
        l2TxHash: HASH,
      })
    })

    it("an abort after the node accepted the tx is never CANCELLED", async () => {
      await setup()
      const outcome = await runTrackedOperation(sendRow(), async ({ operationId }) => {
        currentOperation()!.submittedTxHash = HASH
        cancelOperation(operationId)
        throw makeAbortError()
      })

      expect(outcome).toMatchObject({
        success: false,
        aborted: false,
        submittedTrackingFailed: true,
        txHash: HASH,
      })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        txHash: HASH,
        detailedStatus: QueueStatus.PENDING,
      })
    })

    it("a throw after submit with completeOnReturn writes FAILED with the hash", async () => {
      await setup()
      const outcome = await runTrackedOperation(
        sendRow(),
        async () => {
          currentOperation()!.submittedTxHash = HASH
          throw new Error("link generation failed")
        },
        { completeOnReturn: true },
      )

      expect(outcome).toMatchObject({
        success: false,
        submittedTrackingFailed: false,
        txHash: HASH,
      })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        txHash: HASH,
        detailedStatus: QueueStatus.FAILED,
        error: "link generation failed",
      })
    })

    it("withdraw throw after submit with completeOnReturn keeps the burn open with its hash for the tracker", async () => {
      const { withdrawals } = await setup()
      const outcome = await runTrackedOperation(
        withdrawRow(),
        async () => {
          currentOperation()!.submittedTxHash = HASH
          throw new Error("late")
        },
        { completeOnReturn: true },
      )

      expect(outcome).toMatchObject({ success: false, txHash: HASH, submittedTrackingFailed: true })
      if (outcome.success || outcome.phase !== "run") return
      expect(withdrawals.get(outcome.queueId)).toMatchObject({
        phase: "submitting",
        l2TxHash: HASH,
      })
    })

    it("a row that fails to close after the flow finished keeps the success when completing on return", async () => {
      const { transactions } = await setup()
      vi.spyOn(transactions, "updateTransactionCompletion").mockRejectedValueOnce(
        new Error("disk full"),
      )
      const outcome = await runTrackedOperation(
        paylinkRow(),
        async () => ({ txHash: HASH, paylink: "https://p" }),
        { completeOnReturn: true },
      )

      expect(outcome).toMatchObject({
        success: true,
        txHash: HASH,
        value: { paylink: "https://p" },
      })
      if (!outcome.success) return
      expect((outcome.trackingError as Error).message).toBe("disk full")
      expect(currentOperation()).toBeUndefined()
    })

    it("a hash that fails to stamp after the flow finished is non-retryable when a poller owns the row", async () => {
      const { transactions } = await setup()
      vi.spyOn(transactions, "patchTxHashForQueue").mockRejectedValueOnce(new Error("disk full"))
      const outcome = await runTrackedOperation(sendRow(), async () => ({ txHash: HASH }))

      expect(outcome).toMatchObject({
        success: false,
        phase: "run",
        submittedTrackingFailed: true,
        txHash: HASH,
        error: "disk full",
      })
    })

    it("withdraw throw after submit without completeOnReturn keeps the burn hash and stays open", async () => {
      const { withdrawals } = await setup()
      const outcome = await runTrackedOperation(withdrawRow(), async () => {
        currentOperation()!.submittedTxHash = HASH
        throw new Error("receipt lookup failed")
      })

      expect(outcome).toMatchObject({ success: false, submittedTrackingFailed: true, txHash: HASH })
      if (outcome.success || outcome.phase !== "run") return
      expect(withdrawals.get(outcome.queueId)).toMatchObject({
        phase: "submitting",
        l2TxHash: HASH,
      })
    })

    it("node rejection after the Mining stamp writes FAILED and keeps the hash", async () => {
      await setup()
      const outcome = await runTrackedOperation(sendRow(), async (op) => {
        provingProgress.emitStageStart(ProvingStage.Mining, op.operationId, HASH)
        throw new Error("Tx rejected by node")
      })

      expect(outcome).toMatchObject({ success: false, aborted: false })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.FAILED,
        txHash: HASH,
        error: "Tx rejected by node",
      })
    })

    it("the terminal write failing is the outcome, with the row left as it was", async () => {
      const { transactions } = await setup()
      vi.spyOn(transactions, "updateTransactionCompletion").mockRejectedValueOnce(
        new Error("disk full"),
      )
      const outcome = await runTrackedOperation(sendRow(), async () => {
        throw new Error("boom")
      })

      expect(outcome).toMatchObject({ success: false, phase: "run", error: "disk full" })
      if (outcome.success || outcome.phase !== "run") return
      expect((outcome.cause as Error).message).toBe("disk full")
      expect((await rowOf(outcome.operationId))?.detailedStatus).toBe(QueueStatus.PENDING)
      expect(currentOperation()).toBeUndefined()
    })

    it("a CANCELLED write that fails is a failure, not a cancel, and retires the tracker entry", async () => {
      const { transactions } = await setup()
      vi.spyOn(transactions, "updateTransactionCompletion").mockRejectedValueOnce(
        new Error("disk full"),
      )
      const outcome = await runTrackedOperation(sendRow(), async ({ operationId }) => {
        cancelOperation(operationId)
        throw makeAbortError()
      })

      expect(outcome).toMatchObject({
        success: false,
        phase: "run",
        aborted: false,
        error: "disk full",
      })
      if (outcome.success || outcome.phase !== "run") return
      expect((outcome.cause as Error).message).toBe("disk full")
      expect(TransactionTracker.getInstance().getQueueItem(outcome.queueId)).toBeUndefined()
      expect((await rowOf(outcome.operationId))?.detailedStatus).toBe(QueueStatus.PENDING)
    })

    it("a failed terminal write after submit keeps the ids and hash and releases tracking", async () => {
      const { transactions } = await setup()
      vi.spyOn(transactions, "updateTransactionCompletion").mockRejectedValueOnce(
        new Error("disk full"),
      )
      const outcome = await runTrackedOperation(
        sendRow(),
        async () => {
          currentOperation()!.submittedTxHash = HASH
          throw new Error("late")
        },
        { completeOnReturn: true },
      )

      expect(outcome).toMatchObject({
        success: false,
        phase: "run",
        error: "disk full",
        txHash: HASH,
        submittedTrackingFailed: true,
      })
      if (outcome.success || outcome.phase !== "run") return
      expect(outcome.queueId).toBeDefined()
      expect(currentOperation()).toBeUndefined()
      provingProgress.emitStageStart(ProvingStage.Mining, outcome.operationId, "0xlate")
      await flush()
      expect((await rowOf(outcome.operationId))?.txHash).toBe("")
    })

    it("a Mining event during the terminal write no longer reaches the row", async () => {
      const { transactions } = await setup()
      const original = transactions.updateTransactionCompletion.bind(transactions)
      let opId = ""
      vi.spyOn(transactions, "updateTransactionCompletion").mockImplementationOnce(
        async (...args) => {
          provingProgress.emitStageStart(ProvingStage.Mining, opId, HASH)
          await flush()
          return original(...args)
        },
      )
      const outcome = await runTrackedOperation(sendRow(), async ({ operationId }) => {
        opId = operationId
        throw new Error("boom")
      })

      expect(outcome).toMatchObject({ success: false, error: "boom" })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.FAILED,
        txHash: "",
      })
    })

    it("the outcome resolves only once the terminal state is readable", async () => {
      const adapter = new DeferredSetItemAdapter()
      await setup(adapter)
      let settled = false
      const running = runTrackedOperation(sendRow(), async () => {
        throw new Error("boom")
      }).then((o) => {
        settled = true
        return o
      })
      // The pending row write, then the terminal write, both sit in the adapter's queue.
      for (let i = 0; i < 20 && adapter.pendingSetItems.length === 0; i++) await flush()
      adapter.flushOne()
      for (let i = 0; i < 20 && adapter.pendingSetItems.length === 0; i++) await flush()
      await flush()
      expect(settled).toBe(false)
      while (adapter.flushOne()) await flush()
      const outcome = await running
      expect(settled).toBe(true)
      if (outcome.success || outcome.phase !== "run") return
      expect((await rowOf(outcome.operationId))?.detailedStatus).toBe(QueueStatus.FAILED)
      expect(currentOperation()).toBeUndefined()
    })
  })

  describe("setup failures", () => {
    it("another operation live → setup outcome, nothing written", async () => {
      const { transactions } = await setup()
      provingProgress.registerOperationContext({
        abortController: new AbortController(),
        operationId: "other",
        kind: "send",
        submitStarted: false,
      })

      const run = vi.fn(async () => ({}))
      const outcome = await runTrackedOperation(sendRow(), run)

      expect(outcome).toMatchObject({
        success: false,
        phase: "setup",
        error: "LocalProvingInFlight",
      })
      expect(run).not.toHaveBeenCalled()
      expect(await transactions.getTransactions()).toHaveLength(0)
      expect(currentOperation()?.operationId).toBe("other")
    })

    it("a seed that persisted before its write rejected is cleaned up best-effort and the next operation starts clean", async () => {
      const { transactions } = await setup()
      const original = transactions.addPreSubmitTokenTransaction.bind(transactions)
      vi.spyOn(transactions, "addPreSubmitTokenTransaction").mockImplementationOnce(
        async (...args) => {
          await original(...args)
          throw new Error("write failed after persist")
        },
      )
      const cleanup = vi
        .spyOn(transactions, "updateTransactionCompletion")
        .mockRejectedValueOnce(new Error("cleanup failed"))
      const run = vi.fn(async () => ({}))
      const outcome = await runTrackedOperation(sendRow(), run)

      expect(outcome).toMatchObject({
        success: false,
        phase: "setup",
        error: "write failed after persist",
      })
      if (outcome.success || outcome.phase !== "setup") return
      expect(outcome.queueId).toBeDefined()
      expect(outcome.operationId).toBeDefined()
      expect(cleanup).toHaveBeenCalledTimes(1)
      expect(run).not.toHaveBeenCalled()
      expect(currentOperation()).toBeUndefined()
      expect(TransactionTracker.getInstance().getQueueItem(outcome.queueId!)).toBeUndefined()
      // The map entry is gone: a Mining event for the seed no longer reaches it.
      provingProgress.emitStageStart(ProvingStage.Mining, outcome.operationId!, HASH)
      await flush()
      expect((await rowOf(outcome.operationId!))?.txHash).toBe("")

      const next = await runTrackedOperation(sendRow(), async () => ({ txHash: HASH }))
      expect(next.success).toBe(true)
    })

    it("row write rejection → setup outcome with the minted queue id, operation ended", async () => {
      const { transactions } = await setup()
      vi.spyOn(transactions, "addPreSubmitTokenTransaction").mockRejectedValueOnce(
        new Error("write failed"),
      )
      const run = vi.fn(async () => ({}))
      const outcome = await runTrackedOperation(sendRow(), run)

      expect(outcome).toMatchObject({ success: false, phase: "setup", error: "write failed" })
      if (outcome.success || outcome.phase !== "setup") return
      expect(outcome.queueId).toBeDefined()
      expect(run).not.toHaveBeenCalled()
      expect(currentOperation()).toBeUndefined()
      expect(TransactionTracker.getInstance().getQueueItem(outcome.queueId!)?.status).toBe(
        QueueStatus.FAILED,
      )
    })
  })

  describe("with the lifecycle bridge attached", () => {
    it("a refund whose sdk call throws SubmittedPendingRecordPersistError stays open with its hash", async () => {
      const { lifecycle } = await setup()
      lifecycle.subscribeToProvingProgress()
      const outcome = await runTrackedOperation(
        {
          kind: "paylink-refund",
          row: { action: PaylinkActionEnum.CLAIM_BACK, flavor: "direct", token: token() },
        },
        async ({ operationId }) => {
          provingProgress.emitStageStart(ProvingStage.Mining, operationId, HASH)
          throw new SubmittedPendingRecordPersistError(HASH, new Error("disk"))
        },
      )

      expect(outcome).toMatchObject({ success: false, submittedTrackingFailed: true, txHash: HASH })
      if (outcome.success || outcome.phase !== "run") return
      await flush()
      expect(await rowOf(outcome.operationId)).toMatchObject({
        txHash: HASH,
        detailedStatus: QueueStatus.MINING,
        status: "pending",
      })
    })

    it("a post-submit failure without completeOnReturn stays open with its hash", async () => {
      const { lifecycle } = await setup()
      lifecycle.subscribeToProvingProgress()
      const outcome = await runTrackedOperation(sendRow(), async ({ operationId }) => {
        provingProgress.emitStageStart(ProvingStage.Mining, operationId, HASH)
        currentOperation()!.submittedTxHash = HASH
        throw new Error("rpc failed")
      })

      expect(outcome).toMatchObject({ success: false, submittedTrackingFailed: true, txHash: HASH })
      if (outcome.success || outcome.phase !== "run") return
      await flush()
      expect(await rowOf(outcome.operationId)).toMatchObject({
        txHash: HASH,
        detailedStatus: QueueStatus.MINING,
        status: "pending",
      })
    })
  })

  describe("lifetime", () => {
    it("a Mining event after the flow settled does not touch the row", async () => {
      await setup()
      const outcome = await runTrackedOperation(sendRow(), async () => {
        throw new Error("boom")
      })
      if (outcome.success) return
      if (outcome.phase !== "run") return

      provingProgress.emitStageStart(ProvingStage.Mining, outcome.operationId, HASH)
      await flush()
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.FAILED,
        txHash: "",
      })
    })

    it("two operations run back to back once the first ended", async () => {
      await setup()
      const first = await runTrackedOperation(sendRow(), async () => ({ txHash: HASH }))
      const second = await runTrackedOperation(sendRow(), async () => ({ txHash: HASH }))
      expect(first.success).toBe(true)
      expect(second.success).toBe(true)
    })
  })

  describe("named operations", () => {
    it("the row, the live operation and run's operation all carry the given id", async () => {
      await setup()
      const id = nextOperationId("send")
      const outcome = await runTrackedOperation(
        sendRow(),
        async (op) => {
          expect(op.operationId).toBe(id)
          expect(currentOperation()?.operationId).toBe(id)
          expect((await rowOf(id))?.detailedStatus).toBe(QueueStatus.PENDING)
          provingProgress.emitStageStart(ProvingStage.Mining, id, HASH)
          return {}
        },
        { operationId: id },
      )

      expect(outcome).toMatchObject({ success: true, operationId: id })
      expect(await rowOf(id)).toMatchObject({ detailedStatus: QueueStatus.MINING, txHash: HASH })
    })

    it.each([
      ["send", sendRow],
      ["withdraw", withdrawRow],
    ] as const)(
      "%s: a cancel before the operation opens refuses it with nothing written",
      async (kind, makeRow) => {
        const { transactions, withdrawals } = await setup()
        const id = nextOperationId(kind)
        claimOperation(id)
        expect(cancelOperation(id)).toBe("aborted")
        const run = vi.fn(async () => ({}))

        const outcome = await runTrackedOperation(makeRow(), run, { operationId: id })
        retireOperation(id)

        expect(outcome).toMatchObject({
          success: false,
          phase: "setup",
          aborted: true,
          operationId: id,
        })
        if (outcome.success) return
        expect(outcome.queueId).toBeUndefined()
        expect((outcome.cause as Error).name).toBe("AbortError")
        expect(run).not.toHaveBeenCalled()
        expect(await transactions.getTransactions()).toHaveLength(0)
        expect(withdrawals.list()).toHaveLength(0)
        expect(TransactionTracker.getInstance().getQueue()).toHaveLength(0)
        expect(currentOperation()).toBeUndefined()
      },
    )
  })

  describe("sealing", () => {
    it.each([
      ["without options", {}],
      ["with settlement", settled()],
    ] as const)(
      "%s: a cancel during a failure's terminal write answers none and the failure stands",
      async (_, opts) => {
        const { transactions } = await setup()
        const id = nextOperationId("send")
        const original = transactions.updateTransactionCompletion.bind(transactions)
        const writing = deferred()
        const release = deferred()
        vi.spyOn(transactions, "updateTransactionCompletion").mockImplementationOnce(
          async (...args) => {
            writing.resolve()
            await release.promise
            return original(...args)
          },
        )
        const thrown = new Error("boom")
        const running = runTrackedOperation(
          sendRow(),
          async () => {
            throw thrown
          },
          { ...opts, operationId: id },
        )
        await writing.promise
        const answer = cancelOperation(id)
        release.resolve()
        const outcome = await running

        expect(answer).toBe("none")
        expect(outcome).toMatchObject({
          success: false,
          phase: "run",
          aborted: false,
          unconfirmed: false,
          error: "boom",
        })
        if (outcome.success) return
        expect(outcome.cause).toBe(thrown)
        expect(await rowOf(id)).toMatchObject({ detailedStatus: QueueStatus.FAILED, error: "boom" })
      },
    )
  })

  describe("settlement: cancels", () => {
    it.each([
      ["send", sendRow],
      ["paylink", paylinkRow],
    ] as const)("%s: a cancel before signing removes the row", async (_, makeRow) => {
      await setup()
      const listeners = provingProgress.listenerCount("signing-end")
      const outcome = await runTrackedOperation(
        makeRow(),
        async ({ operationId }) => {
          cancelOperation(operationId)
          throw makeAbortError()
        },
        settled(),
      )

      expect(outcome).toMatchObject({ success: false, phase: "run", aborted: true })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toBeUndefined()
      expect(TransactionTracker.getInstance().getQueueItem(outcome.queueId)?.status).toBe(
        QueueStatus.CANCELLED,
      )
      expect(provingProgress.listenerCount("signing-end")).toBe(listeners)
    })

    it.each([
      ["send", sendRow],
      ["paylink", paylinkRow],
    ] as const)("%s: a cancel after signing keeps a cancelled row", async (_, makeRow) => {
      await setup()
      const outcome = await runTrackedOperation(
        makeRow(),
        async ({ operationId }) => {
          provingProgress.emitSigningEnd()
          cancelOperation(operationId)
          throw makeAbortError()
        },
        settled(),
      )

      expect(outcome).toMatchObject({ success: false, phase: "run", aborted: true })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.CANCELLED,
        error: CANCELLED_BEFORE_SUBMIT,
      })
    })

    it.each([
      ["unsigned", false, undefined],
      ["signed", true, QueueStatus.CANCELLED],
    ] as const)(
      "%s: an ordinary error after the cancel fired still settles as a cancel",
      async (_, sign, status) => {
        await setup()
        const outcome = await runTrackedOperation(
          sendRow(),
          async ({ operationId }) => {
            if (sign) provingProgress.emitSigningEnd()
            cancelOperation(operationId)
            throw new Error("prover crashed")
          },
          settled(),
        )

        expect(outcome).toMatchObject({ success: false, phase: "run", aborted: true })
        if (outcome.success || outcome.phase !== "run") return
        expect((await rowOf(outcome.operationId))?.detailedStatus).toBe(status)
      },
    )

    it("a failed signing does not count as signed", async () => {
      await setup()
      const outcome = await runTrackedOperation(
        sendRow(),
        async ({ operationId }) => {
          provingProgress.emitSigningEnd(undefined, true)
          cancelOperation(operationId)
          throw makeAbortError()
        },
        settled(),
      )

      expect(outcome).toMatchObject({ success: false, aborted: true })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toBeUndefined()
    })

    it("a signing that ends after its operation does not mark the next one signed", async () => {
      await setup()
      const listeners = provingProgress.listenerCount("signing-end")
      const first = await runTrackedOperation(sendRow(), async () => ({ txHash: HASH }), settled())
      expect(first.success).toBe(true)
      expect(provingProgress.listenerCount("signing-end")).toBe(listeners)
      provingProgress.emitSigningEnd()

      const second = await runTrackedOperation(
        sendRow(),
        async ({ operationId }) => {
          cancelOperation(operationId)
          throw makeAbortError()
        },
        settled(),
      )

      expect(second).toMatchObject({ success: false, aborted: true })
      if (second.success || second.phase !== "run") return
      expect(await rowOf(second.operationId)).toBeUndefined()
    })

    it("withdraw: a cancel after signing fails the record as cancelled before sending", async () => {
      const { withdrawals } = await setup()
      const outcome = await runTrackedOperation(
        withdrawRow(),
        async ({ operationId }) => {
          provingProgress.emitSigningEnd()
          cancelOperation(operationId)
          throw makeAbortError()
        },
        settled(),
      )

      expect(outcome).toMatchObject({ success: false, aborted: true })
      if (outcome.success || outcome.phase !== "run") return
      expect(withdrawals.get(outcome.queueId)).toMatchObject({
        phase: "failed",
        cancelReason: "before-submit",
        error: "Cancelled before sending",
      })
    })

    it("withdraw: a cancel before signing removes the record", async () => {
      const { withdrawals } = await setup()
      const outcome = await runTrackedOperation(
        withdrawRow(),
        async ({ operationId }) => {
          cancelOperation(operationId)
          throw makeAbortError()
        },
        settled(),
      )

      expect(outcome).toMatchObject({ success: false, aborted: true })
      if (outcome.success || outcome.phase !== "run") return
      expect(withdrawals.get(outcome.queueId)).toBeNull()
    })

    it("a cancel during row creation removes the partly written row", async () => {
      const { transactions } = await setup()
      const id = nextOperationId("send")
      const answers: string[] = []
      const original = transactions.addPreSubmitTokenTransaction.bind(transactions)
      vi.spyOn(transactions, "addPreSubmitTokenTransaction").mockImplementationOnce(
        async (...args) => {
          answers.push(cancelOperation(id))
          await original(...args)
          throw new Error("write failed after persist")
        },
      )
      const run = vi.fn(async () => ({}))
      const outcome = await runTrackedOperation(sendRow(), run, { ...settled(), operationId: id })

      expect(answers).toEqual(["aborted"])
      expect(outcome).toMatchObject({ success: false, phase: "setup", aborted: true })
      if (outcome.success || outcome.phase !== "setup") return
      expect(run).not.toHaveBeenCalled()
      expect(await transactions.getTransactions()).toHaveLength(0)
      expect(TransactionTracker.getInstance().getQueueItem(outcome.queueId!)?.status).toBe(
        QueueStatus.CANCELLED,
      )
      expect(currentOperation()).toBeUndefined()
    })

    it("withdraw: a cancel during record creation removes the partly written record", async () => {
      const { withdrawals } = await setup()
      const id = nextOperationId("withdraw")
      const original = withdrawals.create.bind(withdrawals)
      vi.spyOn(withdrawals, "create").mockImplementationOnce(async (record) => {
        cancelOperation(id)
        await original(record)
        throw new Error("write failed after persist")
      })
      const outcome = await runTrackedOperation(withdrawRow(), async () => ({}), {
        ...settled(),
        operationId: id,
      })

      expect(outcome).toMatchObject({ success: false, phase: "setup", aborted: true })
      expect(withdrawals.list()).toHaveLength(0)
    })

    it("a closed passkey prompt without a cancel is discarded", async () => {
      await setup()
      const outcome = await runTrackedOperation(
        sendRow(),
        async () => {
          throw new Error("user backed out")
        },
        { ...settled(), discardRowIf: (err) => (err as Error).message === "user backed out" },
      )

      expect(outcome).toMatchObject({ success: false, aborted: true, error: "user backed out" })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toBeUndefined()
    })

    it("any other failure before sending is an ordinary failure", async () => {
      await setup()
      const readReceipt = vi.fn(async () => receipt(TxStatus.PENDING))
      const outcome = await runTrackedOperation(
        sendRow(),
        async () => {
          throw new Error("boom")
        },
        settled(readReceipt),
      )

      expect(outcome).toMatchObject({ success: false, aborted: false, unconfirmed: false })
      if (outcome.success || outcome.phase !== "run") return
      expect(readReceipt).not.toHaveBeenCalled()
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.FAILED,
        error: "boom",
      })
    })
  })

  describe("settlement: send evidence", () => {
    it("a sent tx whose receipt shows a reverted inclusion fails with its hash and can be retried", async () => {
      await setup()
      const readReceipt = vi.fn(async () =>
        receipt(TxStatus.CHECKPOINTED, TxExecutionResult.REVERTED),
      )
      const outcome = await runTrackedOperation(
        sendRow(),
        async ({ operationId }) => {
          await startSending(operationId)
          currentOperation()!.submittedTxHash = HASH
          throw new Error("Tx reverted")
        },
        settled(readReceipt),
      )

      expect(readReceipt).toHaveBeenCalledTimes(1)
      expect(readReceipt).toHaveBeenCalledWith(HASH)
      expect(outcome).toMatchObject({
        success: false,
        aborted: false,
        unconfirmed: false,
        submittedTrackingFailed: false,
        txHash: HASH,
        error: "Tx reverted",
      })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.FAILED,
        txHash: HASH,
        error: "Tx reverted",
      })
    })

    it.each<[string, TrackedSettlement["readReceipt"]]>([
      ["dropped", async () => receipt(TxStatus.DROPPED)],
      ["pending", async () => receipt(TxStatus.PENDING)],
      ["included and succeeded", async () => receipt(TxStatus.PROPOSED, TxExecutionResult.SUCCESS)],
      [
        "unreadable",
        async () => {
          throw new Error("node down")
        },
      ],
    ])("a sent tx whose receipt is %s fails as unconfirmed", async (_, read) => {
      await setup()
      const readReceipt = vi.fn(read)
      const outcome = await runTrackedOperation(
        sendRow(),
        async ({ operationId }) => {
          await startSending(operationId)
          currentOperation()!.submittedTxHash = HASH
          throw new Error("receipt wait failed")
        },
        settled(readReceipt),
      )

      expect(readReceipt).toHaveBeenCalledTimes(1)
      expect(outcome).toMatchObject({
        success: false,
        aborted: false,
        unconfirmed: true,
        submittedTrackingFailed: false,
        txHash: HASH,
      })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.FAILED,
        txHash: HASH,
        error: SUBMITTED_UNCONFIRMED_ERROR,
      })
    })

    it("a possibly-sent tx whose terminal write fails leaves the row open, stamped and flagged", async () => {
      const { transactions } = await setup()
      vi.spyOn(transactions, "updateTransactionCompletion").mockRejectedValueOnce(
        new Error("disk full"),
      )
      const outcome = await runTrackedOperation(
        sendRow(),
        async ({ operationId }) => {
          await startSending(operationId)
          currentOperation()!.submittedTxHash = HASH
          throw new Error("receipt wait failed")
        },
        settled(async () => receipt(TxStatus.DROPPED)),
      )

      expect(outcome).toMatchObject({
        success: false,
        aborted: false,
        unconfirmed: true,
        submittedTrackingFailed: true,
        txHash: HASH,
        error: "disk full",
      })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        status: "pending",
        txHash: HASH,
        unconfirmedUntilClosed: true,
      })
    })

    it("a row left open that way is never failed by the monitor's dropped reads, even after a reload", async () => {
      const { adapter, transactions } = await setup()
      vi.spyOn(transactions, "updateTransactionCompletion").mockRejectedValueOnce(
        new Error("disk full"),
      )
      const outcome = await runTrackedOperation(
        sendRow(),
        async ({ operationId }) => {
          await startSending(operationId)
          currentOperation()!.submittedTxHash = HASH
          throw new Error("receipt wait failed")
        },
        settled(async () => receipt(TxStatus.DROPPED)),
      )
      if (outcome.success || outcome.phase !== "run") return

      // Dropped reads far enough apart to fail an ordinary pending row.
      let clock = 1_000_000
      const node = { getTxReceipt: vi.fn(async () => receipt(TxStatus.DROPPED)) }
      const monitor = new ReorgMonitor({ node, transactionStorage: transactions, now: () => clock })
      await monitor.runPass()
      clock += 60_000
      await monitor.runPass()
      // A reload: fresh storage over the same adapter, and a fresh monitor.
      ;(TransactionStorage as unknown as { instance: TransactionStorage | null }).instance = null
      const reloaded = TransactionStorage.get(adapter)
      clock += 60_000
      await new ReorgMonitor({ node, transactionStorage: reloaded, now: () => clock }).runPass()

      const row = (await reloaded.getTransactions()).find(
        (t) => t.operationId === outcome.operationId,
      )
      expect(node.getTxReceipt).toHaveBeenCalledTimes(3)
      expect(row).toMatchObject({ status: "pending", txHash: HASH, unconfirmedUntilClosed: true })
      expect(paysRequest(row!)).toBe(true)
    })

    it("a send whose hash cannot be recorded before it leaves is not sent and fails as retryable", async () => {
      const { transactions } = await setup()
      vi.spyOn(transactions, "updateTransaction").mockRejectedValueOnce(new Error("disk full"))
      const readReceipt = vi.fn(async () => receipt(TxStatus.PENDING))
      const outcome = await runTrackedOperation(
        sendRow(),
        async ({ operationId }) => {
          await startSending(operationId)
          throw new Error("unreachable")
        },
        settled(readReceipt),
      )

      expect(readReceipt).not.toHaveBeenCalled()
      expect(outcome).toMatchObject({
        success: false,
        aborted: false,
        unconfirmed: false,
        submittedTrackingFailed: false,
        error: "disk full",
      })
      if (outcome.success || outcome.phase !== "run") return
      expect(outcome.txHash).toBeUndefined()
      const row = await rowOf(outcome.operationId)
      expect(row).toMatchObject({ detailedStatus: QueueStatus.FAILED, error: "disk full" })
      expect(row?.txHash).toBeFalsy()
      expect(row?.unconfirmedUntilClosed).toBeUndefined()
    })

    it("one DROPPED read settles the row as unconfirmed even though the tx turns up later", async () => {
      await setup()
      const readReceipt = vi
        .fn<TrackedSettlement["readReceipt"]>()
        .mockResolvedValueOnce(receipt(TxStatus.DROPPED))
        .mockResolvedValue(receipt(TxStatus.PENDING))
      const outcome = await runTrackedOperation(
        sendRow(),
        async ({ operationId }) => {
          await startSending(operationId)
          throw new Error("fetch failed")
        },
        settled(readReceipt),
      )

      expect(readReceipt).toHaveBeenCalledTimes(1)
      expect(outcome).toMatchObject({ success: false, aborted: false, unconfirmed: true })
      if (outcome.success || outcome.phase !== "run") return
      expect((await rowOf(outcome.operationId))?.error).toBe(SUBMITTED_UNCONFIRMED_ERROR)
    })

    it("a validation rejection after sending started is unconfirmed when the tx was included", async () => {
      await setup()
      const readReceipt = vi.fn(async () =>
        receipt(TxStatus.CHECKPOINTED, TxExecutionResult.SUCCESS),
      )
      const outcome = await runTrackedOperation(
        sendRow(),
        async ({ operationId }) => {
          await startSending(operationId)
          throw new Error("Invalid tx: Existing nullifier")
        },
        settled(readReceipt),
      )

      expect(readReceipt).toHaveBeenCalledWith(HASH)
      expect(outcome).toMatchObject({
        success: false,
        aborted: false,
        unconfirmed: true,
        txHash: HASH,
      })
      if (outcome.success || outcome.phase !== "run") return
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.FAILED,
        txHash: HASH,
        error: SUBMITTED_UNCONFIRMED_ERROR,
      })
    })

    it("a transport error after sending started reads the receipt of the Mining hash", async () => {
      await setup()
      const mined = "0x" + "cd".repeat(32)
      const readReceipt = vi.fn(async () => receipt(TxStatus.PENDING))
      const outcome = await runTrackedOperation(
        sendRow(),
        async ({ operationId }) => {
          await startSending(operationId, mined)
          throw new TypeError("fetch failed")
        },
        settled(readReceipt),
      )

      expect(readReceipt).toHaveBeenCalledWith(mined)
      expect(outcome).toMatchObject({ success: false, unconfirmed: true, txHash: mined })
    })

    it("withdraw: a burn whose dispatch response was lost stays open with its hash, marked unconfirmed", async () => {
      const { withdrawals } = await setup()
      const readReceipt = vi.fn(async () => receipt(TxStatus.PENDING))
      const outcome = await runTrackedOperation(
        withdrawRow(),
        async ({ operationId }) => {
          await startSending(operationId)
          throw new TypeError("fetch failed")
        },
        settled(readReceipt),
      )

      expect(outcome).toMatchObject({
        success: false,
        phase: "run",
        aborted: false,
        unconfirmed: false,
        submittedTrackingFailed: true,
        txHash: HASH,
      })
      if (outcome.success || outcome.phase !== "run") return
      expect(readReceipt).not.toHaveBeenCalled()
      expect(withdrawals.get(outcome.queueId)).toMatchObject({
        phase: "submitting",
        l2TxHash: HASH,
        dispatchUnconfirmed: true,
      })
    })
  })

  describe("without settlement", () => {
    it("withdraw: a cancel after signing removes the record", async () => {
      const { withdrawals } = await setup()
      const outcome = await runTrackedOperation(withdrawRow(), async ({ operationId }) => {
        provingProgress.emitSigningEnd()
        cancelOperation(operationId)
        throw makeAbortError()
      })

      expect(outcome).toMatchObject({ success: false, aborted: true })
      if (outcome.success || outcome.phase !== "run") return
      expect(withdrawals.get(outcome.queueId)).toBeNull()
    })

    it("an ordinary error after a cancel is FAILED", async () => {
      await setup()
      const outcome = await runTrackedOperation(sendRow(), async ({ operationId }) => {
        cancelOperation(operationId)
        throw new Error("prover crashed")
      })

      expect(outcome).toMatchObject({ success: false, aborted: false, error: "prover crashed" })
      if (outcome.success || outcome.phase !== "run") return
      expect((await rowOf(outcome.operationId))?.detailedStatus).toBe(QueueStatus.FAILED)
    })

    it("a dispatch rejection after sending started with no accepted hash is FAILED", async () => {
      await setup()
      const outcome = await runTrackedOperation(
        sendRow(),
        async ({ operationId }) => {
          await startSending(operationId)
          throw new Error("Invalid tx: Existing nullifier")
        },
        { completeOnReturn: true },
      )

      expect(outcome).toMatchObject({
        success: false,
        aborted: false,
        unconfirmed: false,
        submittedTrackingFailed: false,
      })
      if (outcome.success || outcome.phase !== "run") return
      expect(outcome.txHash).toBeUndefined()
      expect(await rowOf(outcome.operationId)).toMatchObject({
        detailedStatus: QueueStatus.FAILED,
        txHash: HASH,
        error: "Invalid tx: Existing nullifier",
      })
    })

    it("withdraw: a dispatch rejection after sending started fails the record", async () => {
      const { withdrawals } = await setup()
      const outcome = await runTrackedOperation(withdrawRow(), async ({ operationId }) => {
        await startSending(operationId)
        throw new Error("Invalid tx: Existing nullifier")
      })

      expect(outcome).toMatchObject({ success: false, aborted: false })
      if (outcome.success || outcome.phase !== "run") return
      const record = withdrawals.get(outcome.queueId)
      expect(record).toMatchObject({ phase: "failed", error: "Invalid tx: Existing nullifier" })
      expect(record?.dispatchUnconfirmed).toBeUndefined()
    })

    it.each([
      ["completing on return", { completeOnReturn: true }, QueueStatus.FAILED, false],
      ["left to the poller", {}, QueueStatus.PENDING, true],
    ] as const)(
      "a submitted tx failure %s keeps its outcome",
      async (_, opts, status, trackingFailed) => {
        await setup()
        const outcome = await runTrackedOperation(
          sendRow(),
          async () => {
            currentOperation()!.submittedTxHash = HASH
            throw new Error("late")
          },
          opts,
        )

        expect(outcome).toMatchObject({
          success: false,
          aborted: false,
          unconfirmed: false,
          submittedTrackingFailed: trackingFailed,
          txHash: HASH,
          error: "late",
        })
        if (outcome.success || outcome.phase !== "run") return
        expect(await rowOf(outcome.operationId)).toMatchObject({
          detailedStatus: status,
          txHash: HASH,
        })
      },
    )

    it("a cancel during row creation is a setup failure that leaves a FAILED row", async () => {
      const { transactions } = await setup()
      const original = transactions.addPreSubmitTokenTransaction.bind(transactions)
      vi.spyOn(transactions, "addPreSubmitTokenTransaction").mockImplementationOnce(
        async (...args) => {
          cancelOperation(currentOperation()!.operationId)
          await original(...args)
          throw new Error("write failed after persist")
        },
      )
      const outcome = await runTrackedOperation(sendRow(), async () => ({}))

      expect(outcome).toMatchObject({
        success: false,
        phase: "setup",
        aborted: false,
        error: "write failed after persist",
      })
      if (outcome.success || outcome.phase !== "setup") return
      expect(await rowOf(outcome.operationId!)).toMatchObject({
        detailedStatus: QueueStatus.FAILED,
      })
    })
  })
})
