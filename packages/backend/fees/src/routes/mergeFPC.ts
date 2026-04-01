import express, { Request, Response, Router } from "express"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { logger } from "@obsidion/sdk"
import type { MergeFPCService } from "../ObsidionFPC/index.js"
import type { SponsorRequest, UnifiedFeeRequest } from "../ObsidionFPC/types.js"

/**
 * Create unified FPC routes for both sponsor and quote flows.
 */
export function createMergeFPCRouter(service: MergeFPCService): Router {
  const router: Router = express.Router()

  /**
   * POST /fees/api/fpc/sponsor
   * Sponsor flow: check enrollment + rate limit, sign approval.
   */
  router.post("/sponsor", async (req: Request, res: Response) => {
    try {
      const request: SponsorRequest = req.body

      if (!request.userIdHash) {
        return res.status(400).json({
          error: "Missing required field: userIdHash",
        })
      }

      if (!request.gasEstimate) {
        return res.status(400).json({
          error: "Missing required field: gasEstimate",
        })
      }

      const userIdHash = (
        request.userIdHash.startsWith("0x") ? request.userIdHash : `0x${request.userIdHash}`
      ) as `0x${string}`
      const tpkMHash = (
        request.tpkMHash.startsWith("0x") ? request.tpkMHash : `0x${request.tpkMHash}`
      ) as `0x${string}`

      const result = await service.approveSponsor(
        userIdHash,
        tpkMHash,
        request.p256Signature,
        BigInt(request.gasEstimate),
        request.date,
      )

      return res.json(result)
    } catch (error: any) {
      logger.error("Error during sponsor approval:", error)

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

  /**
   * GET /fees/api/fpc/quote?user=<addr>&accepted_asset=<addr>&fj_amount=<u128>
   *
   * Returns a signed quote for the given parameters.
   */
  router.get("/quote", async (req: Request, res: Response) => {
    try {
      const { user, accepted_asset, fj_amount } = req.query

      if (!user || !accepted_asset || !fj_amount) {
        return res.status(400).json({
          error: "Missing required query parameters: user, accepted_asset, fj_amount",
        })
      }

      const userAddress = AztecAddress.fromString(user as string)
      const assetAddress = AztecAddress.fromString(accepted_asset as string)
      const fjAmount = BigInt(fj_amount as string)

      const quote = await service.getQuote(userAddress, assetAddress, fjAmount)

      return res.json(quote)
    } catch (error: any) {
      logger.error("Error generating quote:", error)
      return res.status(500).json({
        error: error.message,
      })
    }
  })

  /**
   * POST /fees/api/fpc/fee
   * Unified endpoint: sponsor if eligible, quote fallback on rate limit.
   */
  router.post("/fee", async (req: Request, res: Response) => {
    try {
      const request: UnifiedFeeRequest = req.body

      if (!request.user || !request.acceptedAsset || !request.fjAmount) {
        return res.status(400).json({
          error: "Missing required fields: user, acceptedAsset, fjAmount",
        })
      }

      const result = await service.getUnifiedFee(request)
      return res.json(result)
    } catch (error: any) {
      logger.error("Error in unified fee endpoint:", error)

      const statusCode =
        error.message === "User not enrolled"
          ? 404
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
