// FROZEN — deposit-sweep path. This CREATE2 sweep+claim endpoint is the
// relayer's deposit-side entry point, frozen for the live-deployment
// integration: it already fails closed pending its Track 2 replacement and
// rewires onto oxide-native infra in a follow-up, so it is intentionally NOT
// extended or dev-configured here — no behavior change (DESIGN.md §2.4). The
// relayer's L2→L1 withdrawal path (routes/withdraw.ts, L1Withdrawer.ts) is NOT
// frozen — oxide does not subsume it.

import { Router, type Request, type Response } from "express"
import { randomUUID } from "crypto"
import { validateRequest } from "../validation/middleware.js"
import { sweepRequestSchema } from "../validation/schemas.js"
import { JobQueue, type Job, type SweepJobParams } from "../JobQueue.js"
import type { BridgeService } from "../BridgeService.js"
import type { IRelayerStore } from "../db/IRelayerStore.js"
import { jobResponse, sendError } from "../utils.js"
import { createSweepWorker } from "../jobWorkers.js"

export interface SweepRouterDeps {
  store: IRelayerStore
  bridgeService: BridgeService
  sweepQueue: JobQueue
  feePaymentMethod?: any
  /** True while the relayer drains for an environment redeploy — new work is
   *  rejected BEFORE any store write so no row exists to recover later. */
  isDraining?: () => boolean
}

export function createSweepRouter(deps: SweepRouterDeps): Router {
  const { store, bridgeService, sweepQueue, feePaymentMethod, isDraining } = deps

  const router = Router()

  /**
   * POST /
   * Queue a stealth CREATE2 sweep+claim job. Returns jobId immediately.
   *
   * The deposit address was computed off-chain via CREATE2. This endpoint
   * deploys the StealthDeposit contract (constructor auto-sweeps) and
   * claims on L2 using stealth parameters.
   */
  router.post("/", validateRequest(sweepRequestSchema), async (req: Request, res: Response) => {
    if (isDraining?.()) {
      sendError(res, 503, "Relayer is draining for an environment redeploy — retry shortly")
      return
    }
    const { salt, recipientHash, refundAddress, recipient, sharedSecret } = req.body

    const jobId = randomUUID()
    const sweepParams: SweepJobParams = {
      salt,
      recipientHash,
      refundAddress,
      recipient,
      sharedSecret,
    }
    const job: Job = {
      id: jobId,
      type: "sweep",
      status: "pending",
      params: sweepParams,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    await store.addJob(job)
    sweepQueue.addJob(job)

    sweepQueue.enqueue(
      jobId,
      createSweepWorker(jobId, sweepParams, bridgeService, store, sweepQueue, feePaymentMethod),
    )

    res.json({ jobId, status: "pending" })
  })

  /**
   * GET /:jobId
   * Poll sweep job status. Works for both regular and stealth sweep jobs.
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
