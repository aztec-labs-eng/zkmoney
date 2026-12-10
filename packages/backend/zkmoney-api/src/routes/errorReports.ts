import { Router, type RequestHandler } from "express"
import { ERROR_REPORT_MAX_FRAMES } from "@obsidion/core/constants"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import type { Pool } from "../db/pool.js"
import { metricsEnvironment } from "../environment.js"
import { sentryDelivery, type ReportDelivery, type ReportFrame } from "../sentry.js"
import { PASSKEY_CEREMONY_ENUM_PROPS, utcHour, viewerKey } from "./events.js"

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

const label = z.string().regex(/^[\w:.+-]{1,64}$/)
const flag = z.boolean()
// ChromeOS numbers its builds in five digits, as 14541.0.0; six leaves room.
const version = z.string().regex(/^(?:\d{1,6}(?:\.\d{1,6}){0,3}|unknown)$/)
const small = z.int().min(0).max(255)
const capability = <T extends z.ZodType>(value: T) =>
  z.union([
    z.strictObject({ state: z.literal("read"), value }),
    z.strictObject({ state: z.enum(["absent", "timeout", "failed", "pending"]) }),
  ])
const transports = z.array(label).max(8)

/**
 * The passkey snapshot a refusal or failure sheet sends, version 1. Every field has a closed
 * vocabulary, a fixed shape or a small bound: a snapshot that strays anywhere is dropped whole.
 */
export const PasskeyDiagnosticsSchema = z.strictObject({
  version: z.literal(1),
  reference: z.string().regex(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/),
  takenAt: z.iso.datetime(),
  device: z.strictObject({
    userAgent: z.string().max(512),
    os: listed("os"),
    osVersion: version,
    browser: listed("browser"),
    browserVersion: version,
    clientHints: flag,
    maxTouchPoints: small.optional(),
    posture: listed("device_class"),
    isIosDevice: flag,
    iosBehindMacUserAgent: flag,
  }),
  attempt: z
    .strictObject({ ceremony: listed("ceremony"), flow: listed("flow").optional() })
    .optional(),
  request: z
    .strictObject({
      kind: z.enum(["create", "get"]),
      route: listed("route"),
      attachment: z.enum(["platform", "cross-platform"]).optional(),
      residentKey: z.enum(["required", "preferred"]).optional(),
      hints: z.array(z.enum(["hybrid", "client-device", "security-key"])).max(3),
      transports,
      allowCredentials: small,
      prf: listed("prf_requested"),
    })
    .optional(),
  outcome: z.strictObject({
    outcome: listed("outcome").optional(),
    reason: listed("reason").optional(),
    error: z.strictObject({ name: label, message: z.string().max(300).optional() }).optional(),
    refusal: z.strictObject({ class: label, kind: label.optional() }).optional(),
    sameError: flag,
  }),
  response: z
    .strictObject({
      provider: listed("provider"),
      aaguid: aaguid.optional(),
      attachment: z.enum(["platform", "cross-platform"]).optional(),
      transports: transports.optional(),
      flags: z.strictObject({ up: flag, uv: flag, be: flag, bs: flag }).optional(),
      reportedRk: flag.optional(),
      prf: z
        .strictObject({
          enabled: flag.optional(),
          first: small.optional(),
          second: small.optional(),
        })
        .optional(),
    })
    .optional(),
  capabilities: z.strictObject({
    clientCapabilities: capability(
      z.record(label, flag).refine((value) => Object.keys(value).length <= 64),
    ),
    platformAuthenticator: capability(flag),
  }),
})

export type PasskeyReportDiagnostics = z.infer<typeof PasskeyDiagnosticsSchema>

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
  // Checked on its own too: a snapshot that fails PasskeyDiagnosticsSchema is stored as null.
  diagnostics: z.unknown().optional(),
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

/**
 * The passkey snapshot a row keeps: its time cut to the UTC hour, like the row's own times, and no
 * user agent, which the events table also keeps for the device's events.
 */
function storedSnapshot(diagnostics: PasskeyReportDiagnostics) {
  const { userAgent: _userAgent, ...device } = diagnostics.device
  return { ...diagnostics, takenAt: utcHour(new Date(diagnostics.takenAt)), device }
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
    const diagnostics = PasskeyDiagnosticsSchema.safeParse(parsed.data.diagnostics).data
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
        diagnostics,
      }
      if (await deliver(report, environment)) res.status(204).end()
      else res.status(502).json({ error: "report not delivered" })
      return
    }
    try {
      // A report's context names the step of the action_failed event its device sent seconds
      // before, so the row keeps neither an exact time nor the user agent, both of which the events
      // table keeps for that event. Its times take the hour from the column defaults (migration 023).
      await pool.query(
        `INSERT INTO error_reports (title, message, detail, context, session_id, platform, app_version, report_environment, env, diagnostics)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          title,
          message,
          detail ?? (type || frames ? stackText(type, frames ?? []) : null),
          context ?? null,
          session_id ?? null,
          platform ?? null,
          app_version ?? null,
          environment,
          env ? JSON.stringify(env) : null,
          diagnostics ? JSON.stringify(storedSnapshot(diagnostics)) : null,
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
