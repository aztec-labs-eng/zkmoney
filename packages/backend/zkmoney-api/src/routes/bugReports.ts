import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { Router, type RequestHandler } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import type { Pool } from "../db/pool.js"
import { metricsEnvironment } from "../environment.js"
import { viewerKey } from "./events.js"

/**
 * Bug report status. /feedback mints an id per bug report and the wallet keeps it. CI
 * (.github/scripts/mark-fixed-bug-reports.mjs) marks the id fixed when the Linear issue that carries
 * it is completed, and the wallet asks for its fixed ids. The id names its network, so a staging
 * report can never be marked or read on mainnet, nor the reverse.
 */
export type BugReportNetwork = "staging" | "mainnet"

export const BUG_REPORT_ID = /^bug-(staging|mainnet)-[0-9a-f]{24}$/

export function bugReportNetwork(env: NodeJS.ProcessEnv = process.env): BugReportNetwork {
  return metricsEnvironment(env) === "production" ? "mainnet" : "staging"
}

export const mintBugReportId = (network: BugReportNetwork): string =>
  `bug-${network}-${randomBytes(12).toString("hex")}`

/** Optional: unset, the seeding sentinel or a weak key leaves /fixed answering 503. */
export function resolveBugReportsKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = env.BUG_REPORTS_KEY
  return key && key !== "REPLACE" && key.length >= 32 ? key : undefined
}

const ids = (max: number) =>
  z.object({ ids: z.array(z.string().regex(BUG_REPORT_ID)).min(1).max(max) })
const StatusSchema = ids(50)
const FixedSchema = ids(200)

// A wallet checks every few minutes; this leaves room for a crowd behind one shared address.
const statusLimiter = rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: viewerKey,
  message: { error: "Too many requests" },
})

const statusGlobalLimiter = rateLimit({
  windowMs: 60_000,
  max: 10_000,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => "global",
  message: { error: "Status at capacity" },
})

// CI calls once per network per run.
const fixedLimiter = rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => "global",
  message: { error: "Too many requests" },
})

/** Compares fixed-length digests, as metricsKey.ts does, so any presented length is safe. */
function requireBugReportsKey(key: string | undefined): RequestHandler {
  if (!key) {
    return (_req, res) => {
      res.status(503).json({ error: "bug report marking not configured" })
    }
  }
  const expected = createHash("sha256").update(`Bearer ${key}`).digest()
  return (req, res, next) => {
    const presented = createHash("sha256")
      .update(req.get("authorization") ?? "")
      .digest()
    if (!timingSafeEqual(presented, expected)) {
      console.warn("[bug-reports] 401 /fixed")
      res.status(401).json({ error: "unauthorized" })
      return
    }
    next()
  }
}

export function createBugReportsRouter(
  pool: Pool,
  network: BugReportNetwork,
  ingestGate: RequestHandler,
  key: string | undefined,
): Router {
  const router = Router()

  router.post("/status", ingestGate, statusGlobalLimiter, statusLimiter, async (req, res) => {
    const parsed = StatusSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: "invalid ids" })
      return
    }
    try {
      const { rows } = await pool.query<{ id: string; fixed_at: Date }>(
        "SELECT id, fixed_at FROM bug_reports WHERE id = ANY($1) AND fixed_at IS NOT NULL",
        [parsed.data.ids],
      )
      res.json({ fixed: rows.map((row) => ({ id: row.id, fixed_at: row.fixed_at.toISOString() })) })
    } catch (err) {
      console.error("[bug-reports] status failed:", err)
      res.status(500).json({ error: "internal error" })
    }
  })

  router.post("/fixed", fixedLimiter, requireBugReportsKey(key), async (req, res) => {
    const parsed = FixedSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: "invalid ids" })
      return
    }
    const own = parsed.data.ids.filter((id) => id.startsWith(`bug-${network}-`))
    try {
      const { rowCount } = await pool.query(
        "UPDATE bug_reports SET fixed_at = now() WHERE id = ANY($1) AND fixed_at IS NULL",
        [own],
      )
      const marked = rowCount ?? 0
      console.log(`[bug-reports] marked ${marked} of ${parsed.data.ids.length} ids`)
      res.json({ marked })
    } catch (err) {
      console.error("[bug-reports] mark failed:", err)
      res.status(500).json({ error: "internal error" })
    }
  })

  return router
}
