import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import type { Pool } from "../db/pool.js"

/** marketing-web's traffic sources (its metrics.ts `trafficSource`), and `direct`. */
export const WAITLIST_SOURCES = [
  "direct",
  "email",
  "x-post",
  "x-ads",
  "search",
  "telegram",
  "discord",
  "reddit",
  "other",
] as const

export const WaitlistSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .pipe(z.email({ pattern: z.regexes.unicodeEmail })),
  // A source the page names before this list does is stored as `other`, never refused.
  source: z.enum(WAITLIST_SOURCES).default("direct").catch("other"),
  // A field people never see. A bot that fills it gets the usual answer, and nothing is stored.
  website: z.unknown().optional(),
})

// The only limit here guards Postgres. Browsers post straight to api.<domain>, so req.ip is the
// CDN hop, not the visitor: the backend WAF's Waitlist rule (iac/modules/app-tier/waf.tf) limits each visitor.
const globalLimiter = rateLimit({
  windowMs: 60_000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => "global",
  message: { error: "Waitlist at capacity" },
})

/**
 * The app waitlist on marketing-web's /mobile-waitlist/ page. Public and ungated, like the minimum
 * version. It answers 204 for a new email and a listed one alike, so it never says who is on the
 * list.
 */
export function createWaitlistRouter(pool: Pool): Router {
  const router = Router()

  router.post("/", globalLimiter, async (req, res) => {
    const parsed = WaitlistSchema.safeParse(req.body)
    if (!parsed.success) {
      // Never log the body: it holds an email.
      res.status(400).json({ error: "invalid email" })
      return
    }
    const { email, source, website } = parsed.data
    if (website) {
      res.status(204).end()
      return
    }
    try {
      await pool.query(
        "INSERT INTO waitlist_signups (email, source) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING",
        [email, source],
      )
      res.status(204).end()
    } catch (err) {
      console.error("[waitlist] insert failed:", err instanceof Error ? err.message : err)
      res.status(503).json({ error: "waitlist unavailable" })
    }
  })

  return router
}
