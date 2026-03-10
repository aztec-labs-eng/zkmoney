import express, { Request, Response, Router } from "express"
import { logger } from "@obsidion/sdk"
import type { AppAttestService } from "../appAttest/appAttestService.js"
import type { ApproveRequest } from "../appAttest/types.js"

/**
 * Create App Attest routes for transaction approval.
 */
export function createAppAttestRouter(service: AppAttestService): Router {
  const router: Router = express.Router()

  /**
   * POST /fees/api/app-attest/approve
   * Transaction approval: check enrollment + rate limit, sign approval.
   */
  router.post("/approve", async (req: Request, res: Response) => {
    try {
      const request: ApproveRequest = req.body

      if (!request.userIdHash) {
        return res.status(400).json({
          error: "Missing required field: userIdHash",
        })
      }

      const result = await service.approveTransaction(
        request.userIdHash,
        request.tpkMHash,
        request.p256Signature,
        request.validUntil,
      )

      return res.json(result)
    } catch (error: any) {
      logger.error("Error during transaction approval:", error)

      const statusCode =
        error.message === "User not enrolled"
          ? 404
          : error.message === "Daily transaction limit exceeded"
          ? 429
          : error.message === "Invalid P256 signature"
          ? 401
          : 500

      return res.status(statusCode).json({
        error: error.message,
      })
    }
  })

  return router
}
