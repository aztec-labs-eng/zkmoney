import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import type { Pool } from "../db/pool.js"
import { ipKey } from "./events.js"

/** Free-text fields are size-capped, not shape-validated: the client sends whatever the error was. */
export const ErrorReportSchema = z.object({
  title: z.string().min(1).max(128),
  message: z.string().min(1).max(2_048),
  detail: z.string().max(10_000).optional(),
  context: z.string().max(64).optional(),
  session_id: z.string().max(64).optional(),
  platform: z.string().max(32).optional(),
  // 64 chars: deployed builds bake the full 40-char commit SHA, not a semver.
  app_version: z.string().max(64).optional(),
})

/** Titles are the wallet's own strings, but the field is client-controlled, so bound the log line. */
const TITLE_LOG_CHARS = 80

// A user hitting Report is a rare, deliberate act — anything past a trickle is abuse.
const reportsLimiter = rateLimit({
  windowMs: 60_000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKey(req.ip || "unknown"),
  message: { error: "Too many reports" },
})

const globalLimiter = rateLimit({
  windowMs: 60_000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => "global",
  message: { error: "Ingest at capacity" },
})

export function createErrorReportsRouter(pool: Pool): Router {
  const router = Router()

  router.post("/", globalLimiter, reportsLimiter, async (req, res) => {
    const parsed = ErrorReportSchema.safeParse(req.body)
    if (!parsed.success) {
      // Never log the body — reports carry free text; issue paths only.
      console.warn("[error-reports] invalid body:", parsed.error.issues.map((i) => i.path.join(".")).join(","))
      res.status(400).json({ error: "invalid report" })
      return
    }
    const { title, message, detail, context, session_id, platform, app_version } = parsed.data
    const userAgent = req.headers["user-agent"]?.slice(0, 256) ?? null
    try {
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO error_reports (title, message, detail, context, session_id, platform, app_version, user_agent)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id`,
        [
          title,
          message,
          detail ?? null,
          context ?? null,
          session_id ?? null,
          platform ?? null,
          app_version ?? null,
          userAgent,
        ],
      )
      // Enough to see a report land and know which flow raised it, without putting the free text
      // in CloudWatch: `message` and `detail` may embed tags or addresses, so only their sizes go.
      console.log("[error-reports] stored", {
        id: inserted.rows[0]?.id,
        title: title.slice(0, TITLE_LOG_CHARS),
        context: context ?? null,
        platform: platform ?? null,
        app_version: app_version ?? null,
        messageChars: message.length,
        detailChars: detail?.length ?? 0,
      })
      res.status(204).end()
    } catch (err) {
      // Code only, as in /paylink-events: a Postgres error quotes the offending row, which here is
      // the report's own free text.
      console.error("[error-reports] insert failed:", (err as { code?: string }).code ?? "unknown")
      res.status(500).json({ error: "internal error" })
    }
  })

  return router
}
