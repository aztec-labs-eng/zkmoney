/**
 * GET /transfers/:recipientHash — receiver polling.
 *
 * Unauthenticated by design. Response rows drop any sender identifier; the
 * recipient decrypts `encryptedSender` locally and passes the plaintext
 * address to `pxe.registerSender`. Hard page cap of 100 rows.
 */

import { Router, type Request, type Response, type Router as ExpressRouter } from "express"
import rateLimit from "express-rate-limit"
import { and, eq, gt } from "drizzle-orm"
import { validateRequest } from "../middleware/validation.js"
import { getTransfersParamsSchema } from "../validation/schemas.js"
import { transferEvents } from "../db/schema.js"
import type { Database } from "../db/index.js"
import type { NetworkTag } from "../appAttest/constants.js"

export interface CreatePollRouterOptions {
  rateLimit?: boolean
}

export function createPollRouter(
  db: Database,
  network: NetworkTag,
  options: CreatePollRouterOptions = {},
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
    validateRequest(getTransfersParamsSchema, "params"),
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
          eq(transferEvents.network, network),
          eq(transferEvents.recipientHash, recipientHash),
        ]
        if (cursor !== null) {
          conditions.push(gt(transferEvents.id, cursor))
        }

        const rows = await db
          .select({
            id: transferEvents.id,
            encryptedSender: transferEvents.encryptedSender,
            createdAt: transferEvents.createdAt,
          })
          .from(transferEvents)
          .where(and(...conditions))
          .orderBy(transferEvents.id)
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
        console.error("[GET /transfers] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}
