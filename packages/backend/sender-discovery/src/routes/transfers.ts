/**
 * POST /transfer — Sender announces a transfer (Ed25519-signed)
 * GET /transfers/:recipientHash — Receiver polls for new senders (cursor-based)
 */

import { Router } from "express"
import type { Request, Response } from "express"
import rateLimit from "express-rate-limit"
import { ed25519 } from "@noble/curves/ed25519"
import { eq, and, gt } from "drizzle-orm"
import { db } from "../db/index.js"
import { transferEvents } from "../db/schema.js"
import { validateRequest } from "../middleware/validation.js"
import { postTransferSchema, getTransfersParamsSchema } from "../validation/schemas.js"
import type { DeviceKeyStore } from "../stores/DeviceKeyStore.js"

export interface TransfersRouterOptions {
  rateLimit?: boolean
}

export function createTransfersRouter(
  deviceKeyStore: DeviceKeyStore,
  options: TransfersRouterOptions = {},
): Router {
  const router = Router()

  const postRateLimitMiddleware =
    options.rateLimit === false
      ? []
      : [
          rateLimit({
            windowMs: 15 * 60 * 1000,
            max: 50,
            message: { error: "Too many transfer announcements" },
          }),
        ]

  const getRateLimitMiddleware =
    options.rateLimit === false
      ? []
      : [
          rateLimit({
            windowMs: 1 * 60 * 1000,
            max: 30,
            message: { error: "Too many poll requests" },
          }),
        ]

  // ── POST /transfer ─────────────────────────────────────────────────────────

  router.post(
    "/transfer",
    ...postRateLimitMiddleware,
    validateRequest(postTransferSchema, "body"),
    async (req: Request, res: Response) => {
      try {
        const { senderAddress, recipientHash, deviceKeyId, signature } = req.body

        // 1. Look up device key
        const deviceKey = await deviceKeyStore.getById(deviceKeyId)
        if (!deviceKey) {
          res.status(403).json({ error: "Device key not found" })
          return
        }

        // 2. Verify ownership: key must belong to this sender
        if (deviceKey.senderAddress !== senderAddress) {
          res.status(403).json({ error: "Device key does not belong to this sender" })
          return
        }

        // 3. Check key is not revoked
        if (deviceKey.revokedAt !== null) {
          res.status(403).json({ error: "Device key has been revoked" })
          return
        }

        // 4. Verify Ed25519 signature
        const message = `OBSIDION_SENDER_DISCOVERY_V1:TRANSFER:${senderAddress}:${recipientHash}`
        const messageBytes = new TextEncoder().encode(message)
        const signatureBytes = Buffer.from(signature, "base64")
        const publicKeyBytes = Buffer.from(deviceKey.devicePublicKey, "base64")

        let valid: boolean
        try {
          valid = ed25519.verify(signatureBytes, messageBytes, publicKeyBytes)
        } catch {
          valid = false
        }

        if (!valid) {
          res.status(401).json({ error: "Invalid signature" })
          return
        }

        // 5. Insert transfer event (ignore if already exists)
        // ON CONFLICT DO NOTHING: the first announcement sets created_at, replays are
        // silently ignored. This prevents replay attacks from refreshing created_at
        // and defeating the 30-day TTL cleanup.
        await db
          .insert(transferEvents)
          .values({
            senderAddress,
            recipientHash,
          })
          .onConflictDoNothing({
            target: [transferEvents.senderAddress, transferEvents.recipientHash],
          })

        res.status(201).json({ ok: true })
      } catch (err) {
        console.error("[POST /transfer] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  // ── GET /transfers/:recipientHash ──────────────────────────────────────────

  router.get(
    "/transfers/:recipientHash",
    ...getRateLimitMiddleware,
    validateRequest(getTransfersParamsSchema, "params"),
    async (req: Request, res: Response) => {
      try {
        const recipientHash = req.params.recipientHash as string
        const cursorStr = req.query.cursor as string | undefined
        const cursor = cursorStr ? parseInt(cursorStr, 10) : null

        if (cursorStr && (isNaN(cursor!) || cursor! < 0)) {
          res.status(400).json({ error: "cursor must be a non-negative integer" })
          return
        }

        const conditions = [eq(transferEvents.recipientHash, recipientHash.toLowerCase())]
        if (cursor !== null) {
          conditions.push(gt(transferEvents.id, cursor))
        }

        const results = await db
          .select({
            id: transferEvents.id,
            senderAddress: transferEvents.senderAddress,
            createdAt: transferEvents.createdAt,
          })
          .from(transferEvents)
          .where(and(...conditions))
          .orderBy(transferEvents.id)
          .limit(100)

        const lastId = results.length > 0 ? results[results.length - 1].id : null
        const nextCursor = lastId ?? cursor ?? null

        res.json({
          transfers: results.map((r) => ({
            id: r.id,
            senderAddress: r.senderAddress,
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
