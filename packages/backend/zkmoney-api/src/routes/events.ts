import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import type { Pool } from "../db/pool.js"

/** Lenient by design: unknown event names land anyway; SQL filters later. */
export const EventSchema = z.object({
  event: z.string().min(1).max(64),
  session_id: z.string().max(64).optional(),
  platform: z.string().max(32).optional(),
  // 64 chars: deployed builds bake the full 40-char commit SHA, not a semver.
  app_version: z.string().max(64).optional(),
  props: z.record(z.string(), z.unknown()).optional(),
})

// IPv6 callers rotate freely inside their delegated prefix, so key them by prefix, not address.
// ponytail: /64 grouping; a /56-rotating attacker still gets 256 buckets — the global cap bounds that.
export function ipKey(ip: string): string {
  if (!ip.includes(":")) return ip
  const [head, tail = ""] = ip.split("::")
  const h = head ? head.split(":") : []
  const t = tail ? tail.split(":") : []
  return [...h, ...Array(8 - h.length - t.length).fill("0"), ...t].slice(0, 4).join(":")
}

// One onboarding session emits ~15 events; 120/min/IP is generous headroom.
const eventsLimiter = rateLimit({
  windowMs: 60_000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKey(req.ip || "unknown"),
  message: { error: "Too many events" },
})

// Aggregate backstop: bounds total ingest even when per-IP buckets are rotated.
const globalLimiter = rateLimit({
  windowMs: 60_000,
  max: 3_000,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => "global",
  message: { error: "Ingest at capacity" },
})

export function createEventsRouter(pool: Pool): Router {
  const router = Router()

  // ponytail: single-event POST; add an array body if volume ever matters.
  router.post("/", globalLimiter, eventsLimiter, async (req, res) => {
    const parsed = EventSchema.safeParse(req.body)
    if (!parsed.success) {
      // Never log the body — issue paths only.
      console.warn("[events] invalid body:", parsed.error.issues.map((i) => i.path.join(".")).join(","))
      res.status(400).json({ error: "invalid event" })
      return
    }
    const { event, session_id, platform, app_version, props } = parsed.data
    // Browser/OS breakdowns come from the User-Agent request header, not the client body.
    const userAgent = req.headers["user-agent"]?.slice(0, 256) ?? null
    try {
      await pool.query(
        `INSERT INTO events (event, session_id, platform, app_version, user_agent, payload)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          event,
          session_id ?? null,
          platform ?? null,
          app_version ?? null,
          userAgent,
          JSON.stringify(props ?? {}),
        ],
      )
      res.status(204).end()
    } catch (err) {
      console.error("[events] insert failed:", err)
      res.status(500).json({ error: "internal error" })
    }
  })

  return router
}
