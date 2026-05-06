import express, { Request, Response, Router } from "express"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { logger } from "@obsidion/sdk"
import type { ObsidionFPCService } from "../ObsidionFPC/index.js"

/**
 * Create the ObsidionFPC quote request handler.
 */
export function createObsidionFPCQuoteHandler(service: ObsidionFPCService) {
  return async (req: Request, res: Response) => {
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
      logger.error("Error generating ObsidionFPC quote:", error)
      return res.status(500).json({
        error: error.message,
      })
    }
  }
}

/**
 * Create ObsidionFPC quote routes.
 */
export function createObsidionFPCRouter(service: ObsidionFPCService): Router {
  const router: Router = express.Router()

  /**
   * GET /fees/api/fpc/quote?user=<addr>&accepted_asset=<addr>&fj_amount=<u128>
   *
   * Returns a signed quote for the given parameters.
   */
  router.get("/quote", createObsidionFPCQuoteHandler(service))

  return router
}
