import { describe, it, expect, vi, beforeEach } from "vitest"
import { recoverIncompleteJobs } from "../src/utils/recoverIncompleteJobs.js"
import { RelayerState } from "../src/RelayerState.js"
import type { Job, SweepJobParams, WithdrawJobParams } from "../src/JobQueue.js"
import type { IRelayerStore } from "../src/db/IRelayerStore.js"
import { createLogger } from "@aztec/foundation/log"
import type { Address, Hex } from "viem"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeSweepJob(overrides: Partial<Job> = {}): Job {
  const params: SweepJobParams = {
    salt: ("0x" + "aa".repeat(32)) as Hex,
    recipientHash: ("0x" + "bb".repeat(32)) as Hex,
    refundAddress: ("0x" + "cc".repeat(20)) as Address,
    recipient: Fr.random().toString(),
    sharedSecret: ("0x" + "ee".repeat(32)) as Hex,
    stealthTag: ("0x" + "ff".repeat(32)) as Hex,
    nonce: "42" as string,
  }
  return {
    id: "sweep-job-1",
    type: "sweep",
    status: "pending",
    params,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  }
}

function makeWithdrawJob(overrides: Partial<Job> = {}): Job {
  const params: WithdrawJobParams = {
    blockNumber: 100,
    amount: "1000000",
    recipient: ("0x" + "ab".repeat(20)) as Address,
    l2TxHash: ("0x" + "cd".repeat(32)) as Hex,
  }
  return {
    id: "withdraw-job-1",
    type: "withdraw",
    status: "pending",
    params,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  }
}

function createMockQueue() {
  return {
    addJob: vi.fn(),
    enqueue: vi.fn(),
    getJob: vi.fn(),
    listJobs: vi.fn().mockReturnValue([]),
    get runningCount() {
      return 0
    },
  }
}

function createMockBridgeService() {
  return {
    registerBridgeContracts: vi.fn(),
    processDeposit: vi.fn(),
    withdrawFromL1: vi.fn(),
  } as any
}

const logger = createLogger("test")

// ── Tests ────────────────────────────────────────────────────────────────────

describe("recoverIncompleteJobs", () => {
  let store: IRelayerStore
  let sweepQueue: ReturnType<typeof createMockQueue>
  let withdrawQueue: ReturnType<typeof createMockQueue>
  let bridgeService: ReturnType<typeof createMockBridgeService>

  beforeEach(() => {
    store = new RelayerState()
    sweepQueue = createMockQueue()
    withdrawQueue = createMockQueue()
    bridgeService = createMockBridgeService()
  })

  it("returns early with no calls when store has no jobs", async () => {
    await recoverIncompleteJobs(
      store,
      sweepQueue as any,
      withdrawQueue as any,
      bridgeService,
      undefined,
      logger,
    )

    expect(sweepQueue.addJob).not.toHaveBeenCalled()
    expect(withdrawQueue.addJob).not.toHaveBeenCalled()
    expect(sweepQueue.enqueue).not.toHaveBeenCalled()
    expect(withdrawQueue.enqueue).not.toHaveBeenCalled()
  })

  it("skips jobs with status 'done'", async () => {
    const doneJob = makeSweepJob({ status: "done" })
    await store.addJob(doneJob)

    await recoverIncompleteJobs(
      store,
      sweepQueue as any,
      withdrawQueue as any,
      bridgeService,
      undefined,
      logger,
    )

    expect(sweepQueue.addJob).not.toHaveBeenCalled()
    expect(sweepQueue.enqueue).not.toHaveBeenCalled()
  })

  it("skips jobs with status 'failed'", async () => {
    const failedJob = makeWithdrawJob({ status: "failed" })
    await store.addJob(failedJob)

    await recoverIncompleteJobs(
      store,
      sweepQueue as any,
      withdrawQueue as any,
      bridgeService,
      undefined,
      logger,
    )

    expect(withdrawQueue.addJob).not.toHaveBeenCalled()
    expect(withdrawQueue.enqueue).not.toHaveBeenCalled()
  })

  it("enqueues pending sweep jobs without resetting status", async () => {
    const pendingJob = makeSweepJob({ status: "pending" })
    await store.addJob(pendingJob)

    await recoverIncompleteJobs(
      store,
      sweepQueue as any,
      withdrawQueue as any,
      bridgeService,
      undefined,
      logger,
    )

    expect(sweepQueue.addJob).toHaveBeenCalledWith(
      expect.objectContaining({ id: "sweep-job-1", status: "pending" }),
    )
    expect(sweepQueue.enqueue).toHaveBeenCalledWith("sweep-job-1", expect.any(Function))

    // Verify status was NOT updated in store (no reset needed)
    const storedJob = await store.getJob("sweep-job-1")
    expect(storedJob?.status).toBe("pending")
  })

  it("resets running sweep jobs to pending before enqueuing", async () => {
    const runningJob = makeSweepJob({ id: "sweep-running", status: "running" })
    await store.addJob(runningJob)

    await recoverIncompleteJobs(
      store,
      sweepQueue as any,
      withdrawQueue as any,
      bridgeService,
      undefined,
      logger,
    )

    // Verify status was reset in store
    const storedJob = await store.getJob("sweep-running")
    expect(storedJob?.status).toBe("pending")

    // Verify job was added to queue with pending status
    expect(sweepQueue.addJob).toHaveBeenCalledWith(
      expect.objectContaining({ id: "sweep-running", status: "pending" }),
    )
    expect(sweepQueue.enqueue).toHaveBeenCalledWith("sweep-running", expect.any(Function))
  })

  it("enqueues pending withdraw jobs to the withdraw queue", async () => {
    const pendingJob = makeWithdrawJob({ status: "pending" })
    await store.addJob(pendingJob)

    await recoverIncompleteJobs(
      store,
      sweepQueue as any,
      withdrawQueue as any,
      bridgeService,
      undefined,
      logger,
    )

    expect(withdrawQueue.addJob).toHaveBeenCalledWith(
      expect.objectContaining({ id: "withdraw-job-1", status: "pending" }),
    )
    expect(withdrawQueue.enqueue).toHaveBeenCalledWith("withdraw-job-1", expect.any(Function))
    // Sweep queue should not have been touched
    expect(sweepQueue.addJob).not.toHaveBeenCalled()
  })

  it("resets running withdraw jobs to pending before enqueuing", async () => {
    const runningJob = makeWithdrawJob({ id: "withdraw-running", status: "running" })
    await store.addJob(runningJob)

    await recoverIncompleteJobs(
      store,
      sweepQueue as any,
      withdrawQueue as any,
      bridgeService,
      undefined,
      logger,
    )

    const storedJob = await store.getJob("withdraw-running")
    expect(storedJob?.status).toBe("pending")

    expect(withdrawQueue.addJob).toHaveBeenCalledWith(
      expect.objectContaining({ id: "withdraw-running", status: "pending" }),
    )
    expect(withdrawQueue.enqueue).toHaveBeenCalledWith("withdraw-running", expect.any(Function))
  })

  it("handles a mix of sweep and withdraw jobs with different statuses", async () => {
    await store.addJob(makeSweepJob({ id: "s1", status: "pending" }))
    await store.addJob(makeSweepJob({ id: "s2", status: "running" }))
    await store.addJob(makeSweepJob({ id: "s3", status: "done" }))
    await store.addJob(makeWithdrawJob({ id: "w1", status: "pending" }))
    await store.addJob(makeWithdrawJob({ id: "w2", status: "failed" }))
    await store.addJob(makeWithdrawJob({ id: "w3", status: "running" }))

    await recoverIncompleteJobs(
      store,
      sweepQueue as any,
      withdrawQueue as any,
      bridgeService,
      undefined,
      logger,
    )

    // s1 (pending) + s2 (running→pending) recovered, s3 (done) skipped
    expect(sweepQueue.addJob).toHaveBeenCalledTimes(2)
    expect(sweepQueue.enqueue).toHaveBeenCalledTimes(2)

    // w1 (pending) + w3 (running→pending) recovered, w2 (failed) skipped
    expect(withdrawQueue.addJob).toHaveBeenCalledTimes(2)
    expect(withdrawQueue.enqueue).toHaveBeenCalledTimes(2)

    // Verify running jobs were reset
    expect((await store.getJob("s2"))?.status).toBe("pending")
    expect((await store.getJob("w3"))?.status).toBe("pending")

    // Verify done/failed jobs were NOT touched
    expect((await store.getJob("s3"))?.status).toBe("done")
    expect((await store.getJob("w2"))?.status).toBe("failed")
  })

  it("enqueued sweep worker calls bridgeService.processDeposit when executed", async () => {
    const pendingJob = makeSweepJob({ status: "pending" })
    await store.addJob(pendingJob)

    bridgeService.processDeposit.mockResolvedValue({
      sweep: { txHash: "0xsweephash", depositAddress: "0xdepaddr", amount: 100n },
      claimReceipt: { txHash: { toString: () => "0xclaimhash" } },
      amount: 100n,
    })

    await recoverIncompleteJobs(
      store,
      sweepQueue as any,
      withdrawQueue as any,
      bridgeService,
      undefined,
      logger,
    )

    // Extract the enqueued worker function and execute it
    const workerFn = sweepQueue.enqueue.mock.calls[0][1]
    const result = await workerFn()

    expect(bridgeService.registerBridgeContracts).toHaveBeenCalled()
    expect(bridgeService.processDeposit).toHaveBeenCalled()
    expect(result).toMatchObject({
      sweepTxHash: "0xsweephash",
      claimTxHash: "0xclaimhash",
      claimAlreadyNullified: false,
    })
  })

  it("enqueued withdraw worker calls bridgeService.withdrawFromL1 when executed", async () => {
    const pendingJob = makeWithdrawJob({ status: "pending" })
    await store.addJob(pendingJob)

    bridgeService.withdrawFromL1.mockResolvedValue("0xwithdrawhash")

    await recoverIncompleteJobs(
      store,
      sweepQueue as any,
      withdrawQueue as any,
      bridgeService,
      undefined,
      logger,
    )

    // Extract the enqueued worker function and execute it
    const workerFn = withdrawQueue.enqueue.mock.calls[0][1]
    const result = await workerFn()

    expect(bridgeService.withdrawFromL1).toHaveBeenCalledWith({
      blockNumber: 100,
      amount: 1000000n,
      recipient: "0x" + "ab".repeat(20),
      l2TxHash: "0x" + "cd".repeat(32),
    })
    expect(result).toMatchObject({
      recipient: "0x" + "ab".repeat(20),
      amount: "1000000",
      txHash: "0xwithdrawhash",
    })
  })

  it("passes feePaymentMethod through to sweep worker", async () => {
    const pendingJob = makeSweepJob({ status: "pending" })
    await store.addJob(pendingJob)

    const mockFeeMethod = { method: "sponsored" }
    bridgeService.processDeposit.mockResolvedValue({
      sweep: { txHash: "0x", depositAddress: "0x", amount: 0n },
      amount: 0n,
    })

    await recoverIncompleteJobs(
      store,
      sweepQueue as any,
      withdrawQueue as any,
      bridgeService,
      mockFeeMethod,
      logger,
    )

    const workerFn = sweepQueue.enqueue.mock.calls[0][1]
    await workerFn()

    // processDeposit's 6th argument should be the feePaymentMethod
    expect(bridgeService.processDeposit.mock.calls[0][5]).toBe(mockFeeMethod)
  })
})
