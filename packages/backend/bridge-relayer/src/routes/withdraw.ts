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
import { BridgeService } from "../BridgeService.js"
import type { IRelayerStore } from "../db/IRelayerStore.js"
import { jobResponse, sendError } from "../utils.js"

export interface WithdrawRouterDeps {
  store: IRelayerStore
  bridgeService: BridgeService
  withdrawQueue: JobQueue
}

export function createWithdrawRouter({ store, bridgeService, withdrawQueue }: WithdrawRouterDeps): Router {
  const router = Router()

  /**
   * POST /
   * Queue an L2→L1 withdrawal finalization. Returns jobId immediately.
   */
  router.post("/", validateRequest(withdrawRequestSchema), async (req: Request, res: Response) => {
    const { blockNumber, amount, recipient, l2TxHash } = req.body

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

    await store.addJob(job)
    withdrawQueue.addJob(job)

    withdrawQueue.enqueue(jobId, async () => {
      const txHash = await bridgeService.withdrawFromL1({
        blockNumber,
        amount: BigInt(amount),
        recipient,
        l2TxHash,
      })

      return {
        recipient,
        amount,
        txHash,
      }
    })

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
