/**
 * Owner Resolution Endpoint
 *
 * GET /resolve-owner/:address — given an L2 address, returns the active tag
 * for the user owning that address (or `tag: null` if no record exists).
 *
 * Used by the mobile app to display a friendly tag in transaction history /
 * profile views when only the L2 address is known.
 */

import { Router, type Request, type Response } from "express"

import type { IUserStore } from "../stores/IUserStore.js"
import { validateRequest } from "../middleware/validation.js"
import { resolveOwnerParamsSchema } from "../validation/resolveOwnerSchema.js"

export function createResolveOwnerRouter(userStore: IUserStore): Router {
  const router = Router()

  router.get("/:address", validateRequest(resolveOwnerParamsSchema, "params"), async (req: Request, res: Response) => {
    try {
      const address = req.params.address as string
      const record = await userStore.getByOwner(address)
      if (!record) {
        res.json({ tag: null })
        return
      }
      res.json({
        tag: record.tag,
        xmtpAddress: record.xmtpAddress ?? null,
        xmtpInboxId: record.xmtpInboxId ?? null,
      })
    } catch (err) {
      console.error("[GET /resolve-owner/:address] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
