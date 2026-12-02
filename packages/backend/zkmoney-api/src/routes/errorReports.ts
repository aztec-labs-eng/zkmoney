import { Router, type RequestHandler } from "express"
import { ERROR_REPORT_MAX_FRAMES } from "@obsidion/core/constants"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import type { Pool } from "../db/pool.js"
import { metricsEnvironment } from "../environment.js"
import { sentryDelivery, type ReportDelivery, type ReportFrame } from "../sentry.js"
import { PASSKEY_CEREMONY_ENUM_PROPS, viewerKey } from "./events.js"

const listed = (prop: string) => z.enum([...PASSKEY_CEREMONY_ENUM_PROPS.get(prop)!])
const major = z.int().min(1).max(999)
// Any 16 bytes, as the client prints them: not an RFC UUID, so `z.uuid()` would refuse real ones.
const aaguid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)

/**
 * A report's device description, in the `passkey_ceremony` vocabulary, plus the AAGUID of a
 * provider the vocabulary can't name.
 */
export const ReportEnvSchema = z.strictObject({
  device_class: listed("device_class"),
  os: listed("os"),
  os_major: major.optional(),
  browser: listed("browser"),
  browser_major: major.optional(),
  provider: listed("provider"),
  aaguid: aaguid.optional(),
})

/** Free-text fields are size-capped, not shape-validated: the client sends whatever the error was. */
export const ErrorReportSchema = z.object({
  title: z.string().min(1).max(128),
  message: z.string().min(1).max(2_048),
  detail: z.string().max(10_000).optional(),
  /** The error's class name and its parsed stack, oldest call first. The wallet sends these, not `detail`. */
  type: z.string().max(64).optional(),
  frames: z
    .array(
      z.object({
        filename: z.string().max(256),
        function: z.string().max(256).optional(),
        lineno: z.int().min(0).optional(),
        colno: z.int().min(0).optional(),
      }),
    )
    .max(ERROR_REPORT_MAX_FRAMES)
    .optional(),
  context: z.string().max(64).optional(),
  session_id: z.string().max(64).optional(),
  platform: z.string().max(32).optional(),
  // 64 chars: deployed builds bake the full 40-char commit SHA, not a semver.
  app_version: z.string().max(64).optional(),
  // Checked on its own: an env that fails ReportEnvSchema is stored as null.
  env: z.unknown().optional(),
})

// A user hitting Report is a rare, deliberate act — anything past a trickle is abuse.
const reportsLimiter = rateLimit({
  windowMs: 60_000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: viewerKey,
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

/** The stack a row keeps for a report that came as frames: newest call first, as a browser prints it. */
function stackText(type: string | undefined, frames: ReportFrame[]): string {
  const lines = frames.map(({ filename, function: name, lineno, colno }) => {
    const at = lineno === undefined ? filename : `${filename}:${lineno}:${colno ?? 0}`
    return `    at ${name ?? "?"} (${at})`
  })
  return [type || "Error", ...lines.reverse()].join("\n")
}

/** With a delivery, a report goes to Sentry and no row is written. Without one, it is stored. */
export function createErrorReportsRouter(
  pool: Pool,
  environment = metricsEnvironment(),
  limiters: RequestHandler[] = [globalLimiter, reportsLimiter],
  deliver: ReportDelivery | null = sentryDelivery(),
): Router {
  const router = Router()

  router.post("/", ...limiters, async (req, res) => {
    const parsed = ErrorReportSchema.safeParse(req.body)
    if (!parsed.success) {
      // Never log the body — reports carry free text; issue paths only.
      console.warn(
        "[error-reports] invalid body:",
        parsed.error.issues.map((i) => i.path.join(".")).join(","),
      )
      res.status(400).json({ error: "invalid report" })
      return
    }
    const { title, message, detail, type, frames, context, session_id, platform, app_version } =
      parsed.data
    const env = ReportEnvSchema.safeParse(parsed.data.env).data
    if (deliver) {
      const report = {
        title,
        message,
        type,
        frames,
        context,
        session_id,
        platform,
        app_version,
        env,
      }
      if (await deliver(report, environment)) res.status(204).end()
      else res.status(502).json({ error: "report not delivered" })
      return
    }
    const userAgent = req.headers["user-agent"]?.slice(0, 256) ?? null
    try {
      await pool.query(
        `INSERT INTO error_reports (title, message, detail, context, session_id, platform, app_version, user_agent, report_environment, env)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          title,
          message,
          detail ?? (type || frames ? stackText(type, frames ?? []) : null),
          context ?? null,
          session_id ?? null,
          platform ?? null,
          app_version ?? null,
          userAgent,
          environment,
          env ? JSON.stringify(env) : null,
        ],
      )
      res.status(204).end()
    } catch (err) {
      console.error("[error-reports] insert failed:", err)
      res.status(500).json({ error: "internal error" })
    }
  })

  return router
}
