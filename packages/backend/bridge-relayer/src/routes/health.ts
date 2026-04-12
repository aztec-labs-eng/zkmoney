import { Router } from "express"
import type { Request, Response } from "express"
import type { Address } from "viem"
import type { BridgeService } from "../BridgeService.js"
import { sendError } from "../utils.js"

interface HealthRouterDeps {
  bridgeService: BridgeService
}

export function createHealthRouter({ bridgeService }: HealthRouterDeps): Router {
  const router = Router()

  router.get("/health", (_req: Request, res: Response) => {
    res.json({
      status: "ok",
      message: "Bridge relayer service is running",
      bridgeServiceReady: true,
    })
  })

  /**
   * GET /balance/:eoaAddress
   * Returns ERC20 balance of the deposit EOA.
   */
  router.get("/balance/:eoaAddress", async (req: Request, res: Response) => {
    const raw = req.params.eoaAddress
    const eoaAddress = typeof raw === "string" ? raw : raw?.[0]
    if (!eoaAddress?.match(/^0x[a-fA-F0-9]{40}$/)) {
      sendError(res, 400, "Invalid eoaAddress")
      return
    }

    try {
      const balance = await bridgeService.getDepositBalance(eoaAddress as Address)
      res.json({ eoaAddress, balance: balance.toString() })
    } catch {
      sendError(res, 500, "Internal server error")
    }
  })

  return router
}
