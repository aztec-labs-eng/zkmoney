import { Router, type Request, type Response } from "express"
import { randomUUID } from "crypto"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { validateRequest } from "../validation/middleware.js"
import { sweepRequestSchema } from "../validation/schemas.js"
import { JobQueue, type Job, type SweepJobParams } from "../JobQueue.js"
import type { BridgeService } from "../BridgeService.js"
import type { IRelayerStore } from "../db/IRelayerStore.js"
import { jobResponse, sendError } from "../utils.js"

export interface SweepRouterDeps {
  store: IRelayerStore
  bridgeService: BridgeService
  sweepQueue: JobQueue
  feePaymentMethod?: any
}

export function createSweepRouter(deps: SweepRouterDeps): Router {
  const { store, bridgeService, sweepQueue, feePaymentMethod } = deps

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
    const { salt, recipientHash, refundAddress, recipient, sharedSecret, stealthTag, nonce } =
      req.body

    const jobId = randomUUID()
    const sweepParams: SweepJobParams = {
      salt,
      recipientHash,
      refundAddress,
      recipient,
      sharedSecret,
      stealthTag,
      nonce,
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

    sweepQueue.enqueue(jobId, async () => {
      const recipientAddress = AztecAddress.fromString(recipient)

      await bridgeService.registerBridgeContracts()

      const result = await bridgeService.processDeposit(
        salt,
        recipientHash,
        refundAddress,
        recipientAddress,
        {
          recipient: recipientAddress,
          sharedSecret: sharedSecret,
          stealthTag: stealthTag,
          nonce: BigInt(nonce),
        },
        feePaymentMethod,
        async (phase, partialResult) => {
          const current = sweepQueue.getJob(jobId)
          if (current) {
            current.phase = phase
            current.updatedAt = Date.now()
            if (partialResult) {
              current.result = { ...(current.result as object), ...partialResult }
            }
            await store.updateJob(jobId, { phase, result: current.result })
          }
        },
      )

      return {
        sweepTxHash: result.sweep.txHash,
        // claimReceipt is undefined when the L1→L2 message was already
        // nullified by a prior run. The job is still success — the gateway
        // marks the record swept based on status === "done".
        claimTxHash: result.claimReceipt
          ? result.claimReceipt.txHash.toString()
          : "(already-nullified)",
        claimAlreadyNullified: result.claimAlreadyNullified ?? false,
        amount: result.amount.toString(),
        depositAddress: result.sweep.depositAddress,
      }
    })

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
