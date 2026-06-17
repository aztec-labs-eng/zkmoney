/**
 * Withdraw Route
 *
 * POST /    — Queue an L2→L1 withdrawal finalization, returns jobId
 * GET  /:jobId — Poll withdrawal job status
 *
 * Mounted at /withdraw in app.ts.
 */

import { Router, type Request, type Response } from "express"
import { randomUUID } from "crypto"
import { validateRequest } from "../validation/middleware.js"
import { withdrawRequestSchema } from "../validation/schemas.js"
import { JobQueue, type Job, type WithdrawJobParams } from "../JobQueue.js"
import type { BridgeService } from "../BridgeService.js"
import { createWithdrawWorker } from "../jobWorkers.js"
import type { IRelayerStore } from "../db/IRelayerStore.js"
import { jobResponse, sendError } from "../utils.js"

/** Postgres unique-violation error code. */
const PG_UNIQUE_VIOLATION = "23505"

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: unknown }).code === PG_UNIQUE_VIOLATION
  )
}

export interface WithdrawRouterDeps {
  store: IRelayerStore
  bridgeService: BridgeService
  withdrawQueue: JobQueue
  /** True while the relayer drains for an environment redeploy — new work is
   *  rejected BEFORE any store write so no row exists to recover later. */
  isDraining?: () => boolean
}

export function createWithdrawRouter({
  store,
  bridgeService,
  withdrawQueue,
  isDraining,
}: WithdrawRouterDeps): Router {
  const router = Router()

  /**
   * POST /
   * Queue an L2→L1 withdrawal finalization. Returns jobId immediately.
   *
   * Idempotent on `l2TxHash`: a second POST for the same hash (from a retry,
   * resumeAll fan-out, or a second device) returns the existing non-terminal
   * jobId rather than enqueuing a duplicate. See migration 002 for the
   * underlying partial unique index.
   */
  router.post("/", validateRequest(withdrawRequestSchema), async (req: Request, res: Response) => {
    if (isDraining?.()) {
      sendError(res, 503, "Relayer is draining for an environment redeploy — retry shortly")
      return
    }
    const { blockNumber, amount, recipient, l2TxHash } = req.body

    // Idempotency check: if there's already a non-terminal job for this
    // l2TxHash, return its id so the client resumes polling the same job
    // instead of spawning a duplicate.
    const existing = await store.findActiveWithdrawJob(l2TxHash)
    if (existing) {
      res.json({ jobId: existing.id, status: existing.status })
      return
    }

    const jobId = randomUUID()
    const withdrawParams: WithdrawJobParams = {
      blockNumber,
      amount,
      recipient,
      l2TxHash,
    }
    const job: Job = {
      id: jobId,
      type: "withdraw",
      status: "pending",
      params: withdrawParams,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    try {
      await store.addJob(job)
    } catch (err) {
      // Narrow race: a concurrent POST for the same l2TxHash won the unique
      // index check above. The partial unique index from migration 002 will
      // reject this insert with error 23505. Re-read and return the winner.
      if (isUniqueViolation(err)) {
        const winner = await store.findActiveWithdrawJob(l2TxHash)
        if (winner) {
          res.json({ jobId: winner.id, status: winner.status })
          return
        }
      }
      throw err
    }
    withdrawQueue.addJob(job)

    withdrawQueue.enqueue(jobId, createWithdrawWorker(withdrawParams, bridgeService))

    res.json({ jobId, status: "pending" })
  })

  /**
   * GET /:jobId
   * Poll withdrawal job status.
   */
  router.get("/:jobId", async (req: Request, res: Response) => {
    const job = await store.getJob(req.params.jobId as string)
    if (!job) {
      sendError(res, 404, "Job not found")
      return
    }
    res.json(jobResponse(job))
  })

  return router
}
