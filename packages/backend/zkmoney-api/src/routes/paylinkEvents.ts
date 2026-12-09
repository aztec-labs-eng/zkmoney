import { createHmac } from "node:crypto"
import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import type { Pool } from "../db/pool.js"
import { viewerKey } from "./events.js"

/**
 * Amount ranges, plus `unknown` for an event whose amount the client could not read: every
 * link_opened (the amount is on chain), a claim whose note read failed, a refund without its create
 * row. `unknown` is never a range.
 */
export const PAYLINK_AMOUNT_BUCKETS = [
  "<5",
  "<10",
  "<50",
  "<100",
  "<500",
  "<1k",
  ">=1k",
  "unknown",
] as const

/** Closed enums + hex/token grammars only — nothing free-form ever reaches the table. */
export const PaylinkEventSchema = z.object({
  paylink_ph: z.string().regex(/^[0-9a-f]{64}$/),
  stage: z.enum(["created", "link_opened", "claimed", "refunded"]),
  flavor: z.enum(["direct", "email", "zk"]),
  amount_bucket: z.enum(PAYLINK_AMOUNT_BUCKETS),
  // 64 chars: deployed builds bake the full 40-char commit SHA, not a semver. The mobile app adds
  // its digits-only build number as build metadata.
  app_version: z
    .string()
    .regex(/^[0-9A-Za-z._-]{1,64}(?:\+\d{1,16})?$/)
    .optional(),
})

const paylinkLimiter = rateLimit({
  windowMs: 60_000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: viewerKey,
  message: { error: "Too many events" },
})

const globalLimiter = rateLimit({
  windowMs: 60_000,
  max: 10_000,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => "global",
  message: { error: "Ingest at capacity" },
})

/** Pepper is injected, not read per request: the router is unusable without a validated one. */
export function createPaylinkEventsRouter(pool: Pool, pepper: string, pepperVersion = 1): Router {
  const router = Router()

  router.post("/", globalLimiter, paylinkLimiter, async (req, res) => {
    const parsed = PaylinkEventSchema.safeParse(req.body)
    if (!parsed.success) {
      // Never log the body — issue paths only.
      console.warn(
        "[paylink-events] invalid body:",
        parsed.error.issues.map((i) => i.path.join(".")).join(","),
      )
      res.status(400).json({ error: "invalid event" })
      return
    }
    const { paylink_ph, stage, flavor, amount_bucket, app_version } = parsed.data
    // Server-side pepper: it keeps the stored pid unlinkable — without it, any link holder could
    // recompute a pid from the tagging key. 32 hex chars = 128 bits, collision-free at funnel scale.
    const pid = createHmac("sha256", pepper).update(paylink_ph).digest("hex").slice(0, 32)
    try {
      await pool.query(
        `INSERT INTO paylink_events (paylink_pid, stage, flavor, amount_bucket, app_version, pepper_version, ts_hour)
         VALUES ($1, $2, $3, $4, $5, $6, date_trunc('hour', now()))`,
        [pid, stage, flavor, amount_bucket, app_version ?? null, pepperVersion],
      )
      res.status(204).end()
    } catch (err) {
      // pg error code only — never the message (may embed connection strings).
      console.error("[paylink-events] insert failed:", (err as { code?: string }).code ?? "unknown")
      res.status(500).json({ error: "internal error" })
    }
  })

  return router
}
