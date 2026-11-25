import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import type { Mailer } from "../mailgun.js"
import { viewerKey } from "./events.js"

/**
 * The id a wallet gives its bug report, which names the wallet's network. The email carries it
 * into the Linear issue, and CI publishes it once that issue is completed
 * (.github/scripts/publish-fixed-bug-reports.mjs).
 */
export const BUG_REPORT_ID = /^bug-(staging|mainnet)-[0-9a-f]{24}$/

/**
 * Settings feedback and bug-report sheets. Email-only — no table: unlike error reports these are
 * read by humans, not queried. Free text is size-capped, not shape-validated. Rating-only feedback
 * is valid; bug reports need text.
 */
export const FeedbackSchema = z
  .object({
    kind: z.enum(["feedback", "bug"]),
    rating: z.enum(["good", "bad"]).optional(),
    text: z.string().max(4_096).optional(),
    session_id: z.string().max(64).optional(),
    platform: z.string().max(32).optional(),
    // 64 chars: deployed builds bake the full 40-char commit SHA, not a semver.
    app_version: z.string().max(64).optional(),
    bug_report_id: z.string().regex(BUG_REPORT_ID).optional(),
  })
  .refine((f) => (f.kind === "bug" ? !!f.text?.trim() : !!f.rating || !!f.text?.trim()), {
    message: "empty submission",
  })

export type Feedback = z.infer<typeof FeedbackSchema>

// Submitting feedback is a rare, deliberate act — same trickle budget as error reports.
const feedbackLimiter = rateLimit({
  windowMs: 60_000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: viewerKey,
  message: { error: "Too many submissions" },
})

const globalLimiter = rateLimit({
  windowMs: 60_000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => "global",
  message: { error: "Ingest at capacity" },
})

export function emailSubject(f: Feedback): string {
  if (f.kind === "bug") return "[zk.money] Bug report"
  return `[zk.money] Feedback${f.rating ? ` — ${f.rating}` : ""}`
}

export function emailText(f: Feedback, userAgent: string | undefined): string {
  return [
    f.rating ? `Rating: ${f.rating}` : null,
    f.text?.trim() ? `Message:\n${f.text.trim()}` : null,
    "—",
    `Platform: ${f.platform ?? "unknown"}`,
    `App version: ${f.app_version ?? "unknown"}`,
    `Report id: ${f.session_id ?? "unknown"}`,
    f.bug_report_id ? `Bug report id: ${f.bug_report_id}` : null,
    `User agent: ${userAgent ?? "unknown"}`,
    `Time: ${new Date().toISOString()}`,
  ]
    .filter((line): line is string => line !== null)
    .join("\n")
}

export function createFeedbackRouter(mailer: Mailer | undefined): Router {
  const router = Router()

  router.post("/", globalLimiter, feedbackLimiter, async (req, res) => {
    if (!mailer) {
      res.status(503).json({ error: "feedback relay not configured" })
      return
    }
    const parsed = FeedbackSchema.safeParse(req.body)
    if (!parsed.success) {
      // Never log the body — submissions carry free text; issue paths only.
      console.warn("[feedback] invalid body:", parsed.error.issues.map((i) => i.path.join(".")).join(","))
      res.status(400).json({ error: "invalid submission" })
      return
    }
    const userAgent = req.headers["user-agent"]?.slice(0, 256)
    const sent = await mailer.send(emailSubject(parsed.data), emailText(parsed.data, userAgent))
    if (sent) res.status(204).end()
    else res.status(502).json({ error: "relay failed" })
  })

  return router
}
