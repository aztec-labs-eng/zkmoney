import { createHash, timingSafeEqual } from "node:crypto"
import { Router, type Request } from "express"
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

/** The general list on /waitlist/ and the campaign lists on /mobile-app/, /card/ and /beta/. */
export const WAITLIST_LISTS = ["general", "app", "card", "beta"] as const

/** What a person can ask to hear about: the mobile app, the Card and the beta program. */
export const WAITLIST_INTERESTS = ["app", "card", "beta"] as const

export const WAITLIST_PHONES = ["iphone", "android"] as const

/** The regions the Card's invites open by. */
export const WAITLIST_REGIONS = [
  "north-america",
  "latin-america-caribbean",
  "europe-central-asia",
  "middle-east-north-africa",
  "sub-saharan-africa",
  "south-asia",
  "east-asia-pacific",
] as const

/** The general list's form names Latin America without the Caribbean; both are one region. */
const REGION_ALIASES: Record<string, string> = { "latin-america": "latin-america-caribbean" }

/** A campaign list's page asks about its own product, so joining it is that interest. */
const LIST_INTEREST: Record<(typeof WAITLIST_LISTS)[number], string | undefined> = {
  general: undefined,
  app: "app",
  card: "card",
  beta: "beta",
}

export const SUGGESTION_MAX = 280
export const UTM_MAX = 100

/** A utm tag as the visit carried it, cut to UTM_MAX. Anything that is not text is dropped. */
const utm = z
  .string()
  .trim()
  .transform((value) => value.slice(0, UTM_MAX) || undefined)
  .optional()
  .catch(undefined)

/** A closed answer the page may not send. A value this list does not know is dropped, not refused. */
const answer = <T extends readonly [string, ...string[]]>(values: T) =>
  z.enum(values).optional().catch(undefined)

export const WaitlistSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .pipe(z.email({ pattern: z.regexes.unicodeEmail })),
  // The /mobile-waitlist/ page sends no list: it is the app's.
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
  // A source the page names before this list does is stored as `other`, never refused.
  source: z.enum(WAITLIST_SOURCES).default("direct").catch("other"),
  utm_source: utm,
  utm_medium: utm,
  utm_campaign: utm,
  // A field people never see. A bot that fills it gets the usual answer, and nothing is stored.
  website: z.unknown().optional(),
})

export type WaitlistSignup = z.output<typeof WaitlistSchema>

/**
 * One row per email. A repeat signup adds its list and interests to the row's, replaces an answer
 * only with a new one, and keeps the utm tags of the first visit that had any.
 */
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

export const EXPORT_COLUMNS = [
  "created_at",
  "updated_at",
  "email",
  "lists",
  "interests",
  "phone_platform",
  "card_region",
  "source",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "feature_suggestion",
] as const

/**
 * One CSV field. A field a spreadsheet would read as a formula gets a leading quote mark, so a
 * signup's text never runs in the sheet that opens the export.
 */
export function csvField(value: unknown): string {
  let text =
    value === null || value === undefined
      ? ""
      : value instanceof Date
      ? value.toISOString()
      : Array.isArray(value)
      ? value.join(" ")
      : String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(rows: Record<string, unknown>[]): string {
  const lines = [EXPORT_COLUMNS.join(",")]
  for (const row of rows)
    lines.push(EXPORT_COLUMNS.map((column) => csvField(row[column])).join(","))
  return `${lines.join("\r\n")}\r\n`
}

/** The export's password, or undefined when the tier has none and the export is off. */
export function resolveExportKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = env.WAITLIST_EXPORT_KEY
  if (!key || key === "REPLACE") return undefined
  if (key.length < 32) {
    console.warn("[waitlist] WAITLIST_EXPORT_KEY is under 32 characters; the export is off")
    return undefined
  }
  return key
}

/** Basic auth with any user name: a browser asks for it, so the export opens from a link. */
function presentedPassword(req: Request): string {
  const header = req.get("authorization") ?? ""
  if (!header.startsWith("Basic ")) return ""
  const decoded = Buffer.from(header.slice(6), "base64").toString("utf8")
  const colon = decoded.indexOf(":")
  return colon < 0 ? "" : decoded.slice(colon + 1)
}

const digest = (value: string) => createHash("sha256").update(value).digest()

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

const exportLimiter = rateLimit({
  windowMs: 10 * 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => "export",
  message: { error: "Too many export requests" },
})

/**
 * The waitlists on marketing-web's /waitlist/, /mobile-app/, /card/ and /beta/ pages, and the app
 * waitlist on /mobile-waitlist/. Public and ungated, like the minimum version. It answers 204 for a
 * new email and a listed one alike, so it never says who is on a list. With WAITLIST_EXPORT_KEY
 * set, GET /export.csv hands the whole list to whoever knows the key.
 */
export function createWaitlistRouter(pool: Pool, exportKey?: string): Router {
  const router = Router()

  router.post("/", globalLimiter, async (req, res) => {
    const parsed = WaitlistSchema.safeParse(req.body)
    if (!parsed.success) {
      // Never log the body: it holds an email.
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

  if (exportKey) {
    const expected = digest(exportKey)
    router.get("/export.csv", exportLimiter, async (req, res) => {
      res.set("Cache-Control", "no-store")
      if (!timingSafeEqual(digest(presentedPassword(req)), expected)) {
        res.set("WWW-Authenticate", 'Basic realm="zk.money waitlist", charset="UTF-8"')
        res.status(401).json({ error: "unauthorized" })
        return
      }
      try {
        const { rows } = await pool.query(
          `SELECT ${EXPORT_COLUMNS.join(
            ", ",
          )} FROM waitlist_signups ORDER BY created_at DESC, email`,
        )
        const day = new Date().toISOString().slice(0, 10)
        res.set("Content-Type", "text/csv; charset=utf-8")
        res.set("Content-Disposition", `attachment; filename="zk-money-waitlist-${day}.csv"`)
        res.send(toCsv(rows))
      } catch (err) {
        console.error("[waitlist] export failed:", err instanceof Error ? err.message : err)
        res.status(503).json({ error: "waitlist unavailable" })
      }
    })
  }

  return router
}
