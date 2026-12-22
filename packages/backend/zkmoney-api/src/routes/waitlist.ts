import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import type { Pool } from "../db/pool.js"

export const WAITLIST_SOURCES = [
  "direct",
  "email",
  "x-post",
  "x-ads",
  "search",
  "telegram",
  "discord",
  "reddit",
  "wallet",
  "other",
] as const

export const WAITLIST_LISTS = ["general", "app", "card", "beta"] as const

export const WAITLIST_INTERESTS = ["app", "card", "beta"] as const

export const WAITLIST_PHONES = ["iphone", "android"] as const

export const WAITLIST_REGIONS = [
  "north-america",
  "latin-america-caribbean",
  "europe-central-asia",
  "middle-east-north-africa",
  "sub-saharan-africa",
  "south-asia",
  "east-asia-pacific",
] as const

const REGION_ALIASES: Record<string, string> = { "latin-america": "latin-america-caribbean" }

const LIST_INTEREST: Record<(typeof WAITLIST_LISTS)[number], string | undefined> = {
  general: undefined,
  app: "app",
  card: "card",
  beta: "beta",
}

export const SUGGESTION_MAX = 280
export const UTM_MAX = 100

const utm = z
  .string()
  .trim()
  .transform((value) => value.slice(0, UTM_MAX) || undefined)
  .optional()
  .catch(undefined)

const answer = <T extends readonly [string, ...string[]]>(values: T) =>
  z.enum(values).optional().catch(undefined)

export const WaitlistSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .pipe(z.email({ pattern: z.regexes.unicodeEmail })),
  list: z.enum(WAITLIST_LISTS).default("app"),
  interests: z
    .array(z.unknown())
    .max(10)
    .catch([])
    .default([])
    .transform((values) => WAITLIST_INTERESTS.filter((interest) => values.includes(interest))),
  phone: answer(WAITLIST_PHONES),
  region: z.preprocess(
    (value) => (typeof value === "string" ? REGION_ALIASES[value] ?? value : value),
    answer(WAITLIST_REGIONS),
  ),
  suggestion: z
    .string()
    .trim()
    .max(SUGGESTION_MAX)
    .transform((value) => value || undefined)
    .optional(),
  source: z.enum(WAITLIST_SOURCES).default("direct").catch("other"),
  utm_source: utm,
  utm_medium: utm,
  utm_campaign: utm,
  website: z.unknown().optional(),
})

export type WaitlistSignup = z.output<typeof WaitlistSchema>

const UPSERT = `
INSERT INTO waitlist_signups AS w (email, source, lists, interests, phone_platform, card_region,
  feature_suggestion, utm_source, utm_medium, utm_campaign)
VALUES ($1, $2, $3::text[], $4::text[], $5, $6, $7, $8, $9, $10)
ON CONFLICT (email) DO UPDATE SET
  lists = ARRAY(SELECT DISTINCT unnest(w.lists || EXCLUDED.lists) ORDER BY 1),
  interests = ARRAY(SELECT DISTINCT unnest(w.interests || EXCLUDED.interests) ORDER BY 1),
  phone_platform = COALESCE(EXCLUDED.phone_platform, w.phone_platform),
  card_region = COALESCE(EXCLUDED.card_region, w.card_region),
  feature_suggestion = COALESCE(EXCLUDED.feature_suggestion, w.feature_suggestion),
  utm_source = CASE WHEN num_nonnulls(w.utm_source, w.utm_medium, w.utm_campaign) = 0
    THEN EXCLUDED.utm_source ELSE w.utm_source END,
  utm_medium = CASE WHEN num_nonnulls(w.utm_source, w.utm_medium, w.utm_campaign) = 0
    THEN EXCLUDED.utm_medium ELSE w.utm_medium END,
  utm_campaign = CASE WHEN num_nonnulls(w.utm_source, w.utm_medium, w.utm_campaign) = 0
    THEN EXCLUDED.utm_campaign ELSE w.utm_campaign END,
  updated_at = now()
`

export function upsertParams(signup: WaitlistSignup): unknown[] {
  const implied = LIST_INTEREST[signup.list]
  const interests = WAITLIST_INTERESTS.filter(
    (interest) => interest === implied || signup.interests.includes(interest),
  )
  return [
    signup.email,
    signup.source,
    [signup.list],
    interests,
    signup.phone ?? null,
    signup.region ?? null,
    signup.suggestion ?? null,
    signup.utm_source ?? null,
    signup.utm_medium ?? null,
    signup.utm_campaign ?? null,
  ]
}

const globalLimiter = rateLimit({
  windowMs: 60_000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => "global",
  message: { error: "Waitlist at capacity" },
})

export function createWaitlistRouter(pool: Pool): Router {
  const router = Router()

  router.post("/", globalLimiter, async (req, res) => {
    const parsed = WaitlistSchema.safeParse(req.body)
    if (!parsed.success) {
      const emailIssue = parsed.error.issues.some((issue) => issue.path[0] === "email")
      res.status(400).json({ error: emailIssue ? "invalid email" : "invalid signup" })
      return
    }
    if (parsed.data.website) {
      res.status(204).end()
      return
    }
    try {
      await pool.query(UPSERT, upsertParams(parsed.data))
      res.status(204).end()
    } catch (err) {
      console.error("[waitlist] insert failed:", err instanceof Error ? err.message : err)
      res.status(503).json({ error: "waitlist unavailable" })
    }
  })

  return router
}
