/**
 * GET /v2/transfers/:recipientHash — receiver polling.
 *
 * See PRIVACY_REFACTOR_PLAN_V2.md §4.3. Unauthenticated (by design — see
 * §11.2). Response rows drop `senderHash`; the recipient decrypts
 * `encryptedSender` locally and passes the plaintext address to
 * `pxe.registerSender`.
 */

import { Router, type Request, type Response, type Router as ExpressRouter } from "express"
import rateLimit from "express-rate-limit"
import { and, eq, gt } from "drizzle-orm"
import { validateRequest } from "../../middleware/validation.js"
import { getV2TransfersParamsSchema } from "../../validation/schemasV2.js"
import { transferEventsV2 } from "../../db/schema.js"
import type { Database } from "../../db/index.js"
import type { NetworkTag } from "../../appAttest/constants.js"

export interface CreateV2PollRouterOptions {
  rateLimit?: boolean
}

export function createV2PollRouter(
  db: Database,
  network: NetworkTag,
  options: CreateV2PollRouterOptions = {},
): ExpressRouter {
  const router = Router()

  const rateLimitMiddleware =
    options.rateLimit === false
      ? []
      : [
          rateLimit({
            windowMs: 1 * 60 * 1000,
            max: 30,
            message: { error: "Too many poll requests" },
          }),
        ]

  router.get(
    "/transfers/:recipientHash",
    ...rateLimitMiddleware,
    validateRequest(getV2TransfersParamsSchema, "params"),
    async (req: Request, res: Response) => {
      try {
        const recipientHash = (req.params as { recipientHash: string }).recipientHash
        const cursorStr = req.query.cursor as string | undefined
        const cursor = cursorStr ? parseInt(cursorStr, 10) : null
        if (cursorStr && (isNaN(cursor!) || cursor! < 0)) {
          res.status(400).json({ error: "cursor must be a non-negative integer" })
          return
        }

        const conditions = [
          eq(transferEventsV2.network, network),
          eq(transferEventsV2.recipientHash, recipientHash),
        ]
        if (cursor !== null) {
          conditions.push(gt(transferEventsV2.id, cursor))
        }

        const rows = await db
          .select({
            id: transferEventsV2.id,
            encryptedSender: transferEventsV2.encryptedSender,
            createdAt: transferEventsV2.createdAt,
          })
          .from(transferEventsV2)
          .where(and(...conditions))
          .orderBy(transferEventsV2.id)
          .limit(100)

        const lastId = rows.length > 0 ? rows[rows.length - 1].id : null
        const nextCursor = lastId ?? cursor ?? null

        res.json({
          transfers: rows.map((r) => ({
            id: r.id,
            encryptedSender: r.encryptedSender,
            createdAt: Math.floor(r.createdAt.getTime() / 1000),
          })),
          nextCursor,
        })
      } catch (err) {
        console.error("[GET /v2/transfers] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}
