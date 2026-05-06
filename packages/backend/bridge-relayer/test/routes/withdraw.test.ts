/**
 * Integration tests for the /withdraw router (src/routes/withdraw.ts).
 *
 * Mounts createWithdrawRouter in a minimal Express app (validation.test.ts
 * pattern) and fires requests via supertest. Focuses on the idempotency
 * contract added in commit d4b5743c:
 *
 *   - pre-insert dedup via store.findActiveWithdrawJob
 *   - PG 23505 unique-violation race recovery (migration 002)
 *   - no double-enqueue on error paths
 *
 * Zod schema coverage already lives in validation.test.ts — we only check
 * that the router wires validateRequest(withdrawRequestSchema) in front of
 * the handler.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import express from "express"
import request from "supertest"
import type { Address, Hex } from "viem"

import { createWithdrawRouter } from "../../src/routes/withdraw.js"
import { RelayerState } from "../../src/RelayerState.js"
import type { Job, WithdrawJobParams } from "../../src/JobQueue.js"
import type { JobQueue } from "../../src/JobQueue.js"
import type { BridgeService } from "../../src/BridgeService.js"
import type { IRelayerStore } from "../../src/db/IRelayerStore.js"

// ── Fixtures ─────────────────────────────────────────────────────────────────

const VALID_RECIPIENT = "0xAbCdEf1234567890AbCdEf1234567890AbCdEf12" as Address
const VALID_L2_TX_HASH = "0xdeadbeefcafebabe" as Hex
const VALID_L1_TX_HASH = ("0x" + "55".repeat(32)) as Hex

const validWithdraw = {
  blockNumber: 100,
  amount: "1000000000000000000",
  recipient: VALID_RECIPIENT,
  l2TxHash: VALID_L2_TX_HASH,
}

function makeWithdrawJob(overrides: Partial<Job> = {}): Job {
  const params: WithdrawJobParams = {
    blockNumber: 100,
    amount: "1000000000000000000",
    recipient: VALID_RECIPIENT,
    l2TxHash: VALID_L2_TX_HASH,
  }
  return {
    id: "existing-withdraw-job",
    type: "withdraw",
    status: "pending",
    params,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  }
}

function makeMockQueue() {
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

function makeMockBridgeService(): BridgeService {
  return { withdrawFromL1: vi.fn() } as unknown as BridgeService
}

interface TestHarness {
  app: express.Express
  store: IRelayerStore
  queue: ReturnType<typeof makeMockQueue>
  bridgeService: BridgeService
}

function buildHarness(storeOverride?: IRelayerStore): TestHarness {
  const store = storeOverride ?? new RelayerState()
  const queue = makeMockQueue()
  const bridgeService = makeMockBridgeService()

  const app = express()
  app.use(express.json())
  app.use(
    "/withdraw",
    createWithdrawRouter({
      store,
      bridgeService,
      withdrawQueue: queue as unknown as JobQueue,
    }),
  )
  return { app, store, queue, bridgeService }
}

// ── POST / — happy path & idempotency ─────────────────────────────────────────

describe("POST /withdraw", () => {
  it("enqueues a new withdraw job and returns { jobId, status: 'pending' }", async () => {
    const { app, store, queue } = buildHarness()
    const addJobSpy = vi.spyOn(store, "addJob")

    const res = await request(app).post("/withdraw").send(validWithdraw)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      jobId: expect.stringMatching(/^[0-9a-f-]{36}$/i), // randomUUID
      status: "pending",
    })
    expect(addJobSpy).toHaveBeenCalledTimes(1)
    expect(queue.addJob).toHaveBeenCalledTimes(1)
    expect(queue.enqueue).toHaveBeenCalledTimes(1)
    expect(queue.enqueue).toHaveBeenCalledWith(res.body.jobId, expect.any(Function))
  })

  it("returns the existing jobId without enqueuing when an active job exists for the same l2TxHash", async () => {
    const store = new RelayerState()
    const existing = makeWithdrawJob({ id: "existing-1", status: "running" })
    await store.addJob(existing)
    const { app, queue } = buildHarness(store)
    const addJobSpy = vi.spyOn(store, "addJob")

    const res = await request(app).post("/withdraw").send(validWithdraw)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ jobId: "existing-1", status: "running" })
    expect(addJobSpy).not.toHaveBeenCalled()
    expect(queue.addJob).not.toHaveBeenCalled()
    expect(queue.enqueue).not.toHaveBeenCalled()
  })

  it("dedupes case-insensitively on l2TxHash", async () => {
    const store = new RelayerState()
    await store.addJob(
      makeWithdrawJob({
        id: "existing-lower",
        params: { ...validWithdraw, l2TxHash: "0xdeadbeefcafebabe" as Hex },
      }),
    )
    const { app, queue } = buildHarness(store)

    const res = await request(app)
      .post("/withdraw")
      .send({ ...validWithdraw, l2TxHash: "0xDEADBEEFCAFEBABE" })

    expect(res.status).toBe(200)
    expect(res.body.jobId).toBe("existing-lower")
    expect(queue.enqueue).not.toHaveBeenCalled()
  })

  it("does not treat a terminal ('failed') prior job as active — allows a new attempt", async () => {
    const store = new RelayerState()
    await store.addJob(makeWithdrawJob({ id: "old-failed", status: "failed" }))
    const { app, queue } = buildHarness(store)

    const res = await request(app).post("/withdraw").send(validWithdraw)

    expect(res.status).toBe(200)
    expect(res.body.jobId).not.toBe("old-failed")
    expect(queue.enqueue).toHaveBeenCalledTimes(1)
  })

  it("returns 400 when the body fails validation (l2TxHash not 0x-prefixed)", async () => {
    const { app, queue } = buildHarness()

    const res = await request(app)
      .post("/withdraw")
      .send({ ...validWithdraw, l2TxHash: "badhash" })

    expect(res.status).toBe(400)
    expect(res.body.error).toBe("Validation failed")
    expect(queue.enqueue).not.toHaveBeenCalled()
  })
})

// ── POST / — PG unique-violation race (migration 002) ────────────────────────

describe("POST /withdraw — concurrent insert race", () => {
  // Helper for tests where the route handler re-throws an unhandled async
  // rejection (Express 4 doesn't auto-forward to error middleware). We
  // suppress process-level failures for the duration of the test, fire the
  // request with a short timeout, and assert on observable side effects.
  let suppressed: (reason: unknown) => void
  beforeEach(() => {
    suppressed = () => {}
    process.on("unhandledRejection", suppressed)
  })
  afterEach(() => {
    process.off("unhandledRejection", suppressed)
  })

  function makeUniqueViolation(): Error {
    const err = new Error("duplicate key value violates unique constraint") as Error & {
      code: string
    }
    err.code = "23505"
    return err
  }

  it("recovers the winner when addJob loses the unique-index race", async () => {
    // First findActiveWithdrawJob (pre-insert) → no winner yet.
    // addJob → rejects with 23505.
    // Second findActiveWithdrawJob (post-violation re-read) → returns winner.
    const winner = makeWithdrawJob({ id: "race-winner", status: "pending" })
    const findActiveWithdrawJob = vi
      .fn<IRelayerStore["findActiveWithdrawJob"]>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(winner)
    const addJob = vi.fn<IRelayerStore["addJob"]>().mockRejectedValue(makeUniqueViolation())
    const getJob = vi.fn<IRelayerStore["getJob"]>()
    const mockStore: IRelayerStore = {
      registerUser: vi.fn(),
      getUser: vi.fn(),
      listUsers: vi.fn(),
      addJob,
      updateJob: vi.fn(),
      getJob,
      findActiveWithdrawJob,
      listJobs: vi.fn(),
      close: vi.fn(),
    }
    const { app, queue } = buildHarness(mockStore)

    const res = await request(app).post("/withdraw").send(validWithdraw)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ jobId: "race-winner", status: "pending" })
    expect(findActiveWithdrawJob).toHaveBeenCalledTimes(2)
    expect(addJob).toHaveBeenCalledTimes(1)
    // Race loser must not enqueue — the winner owns the worker slot.
    expect(queue.addJob).not.toHaveBeenCalled()
    expect(queue.enqueue).not.toHaveBeenCalled()
  })

  it("does not enqueue when addJob hits 23505 but the winner disappears (rethrown)", async () => {
    // Pathological but possible: unique violation, then winner is gone
    // (e.g. terminal-failed between the two reads). Must not silently enqueue.
    const findActiveWithdrawJob = vi
      .fn<IRelayerStore["findActiveWithdrawJob"]>()
      .mockResolvedValue(undefined)
    const addJob = vi.fn<IRelayerStore["addJob"]>().mockRejectedValue(makeUniqueViolation())
    const mockStore: IRelayerStore = {
      registerUser: vi.fn(),
      getUser: vi.fn(),
      listUsers: vi.fn(),
      addJob,
      updateJob: vi.fn(),
      getJob: vi.fn(),
      findActiveWithdrawJob,
      listJobs: vi.fn(),
      close: vi.fn(),
    }
    const { app, queue } = buildHarness(mockStore)

    // Express 4 leaves the async rejection dangling; the request hangs.
    // Short timeout so the test doesn't drag — we assert on side effects.
    await request(app)
      .post("/withdraw")
      .send(validWithdraw)
      .timeout(250)
      .catch(() => null)

    expect(findActiveWithdrawJob).toHaveBeenCalledTimes(2)
    expect(addJob).toHaveBeenCalledTimes(1)
    expect(queue.addJob).not.toHaveBeenCalled()
    expect(queue.enqueue).not.toHaveBeenCalled()
  })

  it("does not enqueue when addJob fails with a non-unique store error", async () => {
    const addJob = vi
      .fn<IRelayerStore["addJob"]>()
      .mockRejectedValue(new Error("db connection refused"))
    const findActiveWithdrawJob = vi
      .fn<IRelayerStore["findActiveWithdrawJob"]>()
      .mockResolvedValue(undefined)
    const mockStore: IRelayerStore = {
      registerUser: vi.fn(),
      getUser: vi.fn(),
      listUsers: vi.fn(),
      addJob,
      updateJob: vi.fn(),
      getJob: vi.fn(),
      findActiveWithdrawJob,
      listJobs: vi.fn(),
      close: vi.fn(),
    }
    const { app, queue } = buildHarness(mockStore)

    await request(app)
      .post("/withdraw")
      .send(validWithdraw)
      .timeout(250)
      .catch(() => null)

    expect(findActiveWithdrawJob).toHaveBeenCalledTimes(1) // only the pre-insert check
    expect(addJob).toHaveBeenCalledTimes(1)
    expect(queue.addJob).not.toHaveBeenCalled()
    expect(queue.enqueue).not.toHaveBeenCalled()
  })
})

// ── GET /:jobId ──────────────────────────────────────────────────────────────

describe("GET /withdraw/:jobId", () => {
  it("supports the mobile polling contract from POST through pending, running, and done", async () => {
    const { app, store, queue } = buildHarness()

    const postRes = await request(app).post("/withdraw").send(validWithdraw)
    expect(postRes.status).toBe(200)
    expect(postRes.body).toEqual({
      jobId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      status: "pending",
    })

    const duplicatePostRes = await request(app).post("/withdraw").send(validWithdraw)
    expect(duplicatePostRes.status).toBe(200)
    expect(duplicatePostRes.body).toEqual({
      jobId: postRes.body.jobId,
      status: "pending",
    })
    expect(queue.enqueue).toHaveBeenCalledTimes(1)

    const pendingRes = await request(app).get(`/withdraw/${postRes.body.jobId}`)
    expect(pendingRes.status).toBe(200)
    expect(pendingRes.body).toEqual({
      jobId: postRes.body.jobId,
      status: "pending",
    })

    await store.updateJob(postRes.body.jobId, { status: "running" })
    const runningRes = await request(app).get(`/withdraw/${postRes.body.jobId}`)
    expect(runningRes.status).toBe(200)
    expect(runningRes.body).toEqual({
      jobId: postRes.body.jobId,
      status: "running",
    })

    await store.updateJob(postRes.body.jobId, {
      status: "done",
      result: {
        recipient: VALID_RECIPIENT,
        amount: validWithdraw.amount,
        txHash: VALID_L1_TX_HASH,
      },
    })
    const doneRes = await request(app).get(`/withdraw/${postRes.body.jobId}`)
    expect(doneRes.status).toBe(200)
    expect(doneRes.body).toEqual({
      jobId: postRes.body.jobId,
      status: "done",
      result: {
        recipient: VALID_RECIPIENT,
        amount: validWithdraw.amount,
        txHash: VALID_L1_TX_HASH,
      },
    })
    expect(doneRes.body.result.txHash).toMatch(/^0x[0-9a-fA-F]{64}$/)
  })

  it("returns the full jobResponse shape when the job exists", async () => {
    const store = new RelayerState()
    const job = makeWithdrawJob({
      id: "job-123",
      status: "done",
      result: { recipient: VALID_RECIPIENT, amount: "1000", txHash: "0xl1hash" },
    })
    await store.addJob(job)
    const { app } = buildHarness(store)

    const res = await request(app).get("/withdraw/job-123")

    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      jobId: "job-123",
      status: "done",
      result: { recipient: VALID_RECIPIENT, amount: "1000", txHash: "0xl1hash" },
    })
  })

  it("returns 404 when the job does not exist", async () => {
    const { app } = buildHarness()

    const res = await request(app).get("/withdraw/nonexistent")

    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: "Job not found" })
  })

  it("includes `error` on failed jobs", async () => {
    const store = new RelayerState()
    await store.addJob(
      makeWithdrawJob({ id: "failed-job", status: "failed", error: "RPC down" }),
    )
    const { app } = buildHarness(store)

    const res = await request(app).get("/withdraw/failed-job")

    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      jobId: "failed-job",
      status: "failed",
      error: "RPC down",
    })
  })
})
