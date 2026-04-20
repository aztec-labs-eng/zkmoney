/**
 * GET /resolve/:tagHash — Public, rate-limited lookup.
 *
 * Returns `{ xmtpAddress, xmtpInboxId }` for a given tag hash.
 * Callers must know the plaintext tag to compute its hash; this is
 * light-touch privacy, not confidentiality.
 */

import { Router } from "express"
import type { Request, Response } from "express"
import rateLimit from "express-rate-limit"
import { validateRequest } from "../middleware/validation.js"
import { resolveParamsSchema } from "../validation/schemas.js"
import type { XmtpRegistryStore } from "../stores/XmtpRegistryStore.js"

export interface ResolveRouterOptions {
  rateLimit?: boolean
}

export function createResolveRouter(
  registryStore: XmtpRegistryStore,
  options: ResolveRouterOptions = {},
): Router {
  const router = Router()

  const rateLimitMiddleware =
    options.rateLimit === false
      ? []
      : [
          rateLimit({
            windowMs: 60 * 1000,
            max: 60,
            message: { error: "Too many resolve requests" },
          }),
        ]

  router.get(
    "/resolve/:tagHash",
    ...rateLimitMiddleware,
    validateRequest(resolveParamsSchema, "params"),
    async (req: Request, res: Response) => {
      try {
        const { tagHash } = req.params as { tagHash: string }
        const record = await registryStore.resolveByTagHash(tagHash)
        if (!record) {
          res.status(404).json({ error: "Tag not registered", code: "NOT_FOUND" })
          return
        }
        res.status(200).json({
          xmtpAddress: record.xmtpAddress,
          xmtpInboxId: record.xmtpInboxId,
        })
      } catch (err) {
        console.error("[GET /resolve] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}
