import { Router, type Request, type Response } from "express"
import { randomUUID } from "crypto"
import { validateRequest } from "../validation/middleware.js"
import { resweepRequestSchema } from "../validation/schemas.js"
import { JobQueue, type Job, type ResweepJobParams } from "../JobQueue.js"
import type { BridgeService } from "../BridgeService.js"
import type { IRelayerStore } from "../db/IRelayerStore.js"
import { createResweepWorker } from "../jobWorkers.js"

/**
 * POST /resweep — Queue a re-sweep + L2 claim against an already-deployed
 * StealthDeposit contract.
 *
 * Triggered by the gateway's TransferListener when it detects a Transfer to
 * a deposit address whose CREATE2 contract was already deployed in a prior
 * sweep. The relayer calls `StealthDeposit.sweep()` (bumping its per-contract
 * nonce), then claims the resulting L1→L2 message on L2.
 *
 * Job status is queried via `GET /sweep/:jobId` (same store, same queue —
 * the prefix is just a routing artefact).
 */
export interface ResweepRouterDeps {
  store: IRelayerStore
  bridgeService: BridgeService
  sweepQueue: JobQueue
  feePaymentMethod?: any
}

export function createResweepRouter(deps: ResweepRouterDeps): Router {
  const { store, bridgeService, sweepQueue, feePaymentMethod } = deps

  const router = Router()

  router.post("/", validateRequest(resweepRequestSchema), async (req: Request, res: Response) => {
    const { depositAddress, recipientHash, recipient, blindingSalt } = req.body

    const jobId = randomUUID()
    const resweepParams: ResweepJobParams = {
      depositAddress,
      recipientHash,
      recipient,
      blindingSalt,
    }
    const job: Job = {
      id: jobId,
      type: "resweep",
      status: "pending",
      params: resweepParams,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    await store.addJob(job)
    sweepQueue.addJob(job)

    sweepQueue.enqueue(
      jobId,
      createResweepWorker(jobId, resweepParams, bridgeService, store, sweepQueue, feePaymentMethod),
    )

    res.json({ jobId, status: "pending" })
  })

  return router
}
