import { createHmac } from "node:crypto"
import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import type { Pool } from "../db/pool.js"
import { viewerKey } from "./events.js"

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

export const PaylinkEventSchema = z.object({
  paylink_ph: z.string().regex(/^[0-9a-f]{64}$/),
  stage: z.enum(["created", "link_opened", "claimed", "refunded"]),
  flavor: z.enum(["direct", "email", "zk"]),
  amount_bucket: z.enum(PAYLINK_AMOUNT_BUCKETS),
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

export function createPaylinkEventsRouter(pool: Pool, pepper: string, pepperVersion = 1): Router {
  const router = Router()

  router.post("/", globalLimiter, paylinkLimiter, async (req, res) => {
    const parsed = PaylinkEventSchema.safeParse(req.body)
    if (!parsed.success) {
      console.warn(
        "[paylink-events] invalid body:",
        parsed.error.issues.map((i) => i.path.join(".")).join(","),
      )
      res.status(400).json({ error: "invalid event" })
      return
    }
    const { paylink_ph, stage, flavor, amount_bucket, app_version } = parsed.data
    const pid = createHmac("sha256", pepper).update(paylink_ph).digest("hex").slice(0, 32)
    try {
      await pool.query(
        `INSERT INTO paylink_events (paylink_pid, stage, flavor, amount_bucket, app_version, pepper_version, ts_hour)
         VALUES ($1, $2, $3, $4, $5, $6, date_trunc('hour', now()))`,
        [pid, stage, flavor, amount_bucket, app_version ?? null, pepperVersion],
      )
      res.status(204).end()
    } catch (err) {
      console.error("[paylink-events] insert failed:", (err as { code?: string }).code ?? "unknown")
      res.status(500).json({ error: "internal error" })
    }
  })

  return router
}
