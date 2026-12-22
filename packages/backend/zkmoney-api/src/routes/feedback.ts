import { randomBytes } from "node:crypto"

import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import type { Mailer } from "../mailgun.js"
import { viewerKey } from "./events.js"

export const BUG_REPORT_ID = /^bug-(staging|mainnet)-[0-9a-f]{24}$/

export const FeedbackSchema = z
  .object({
    kind: z.enum(["feedback", "bug"]),
    rating: z.enum(["good", "bad"]).optional(),
    text: z.string().max(4_096).optional(),
    session_id: z.string().max(64).optional(),
    platform: z.string().max(32).optional(),
    app_version: z.string().max(64).optional(),
    bug_report_id: z.string().regex(BUG_REPORT_ID).optional(),
  })
  .refine((f) => (f.kind === "bug" ? !!f.text?.trim() : !!f.rating || !!f.text?.trim()), {
    message: "empty submission",
  })

export type Feedback = z.infer<typeof FeedbackSchema>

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

const SNIPPET_CHARS = 60

export function emailSubject(f: Feedback, submissionId: string): string {
  const kind = f.kind === "bug" ? "Bug report" : `Feedback${f.rating ? ` — ${f.rating}` : ""}`
  const line = (f.text ?? "")
    .replace(/\p{Cf}/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim()
  const chars = Array.from(line)
  const snippet =
    chars.length > SNIPPET_CHARS ? `${chars.slice(0, SNIPPET_CHARS).join("").trimEnd()}…` : line
  return `[zk.money] ${kind} #${submissionId}${snippet ? ` — ${snippet}` : ""}`
}

export function emailText(
  f: Feedback,
  userAgent: string | undefined,
  submissionId: string,
): string {
  return [
    f.rating ? `Rating: ${f.rating}` : null,
    f.text?.trim() ? `Message:\n${f.text.trim()}` : null,
    "—",
    `Platform: ${f.platform ?? "unknown"}`,
    `App version: ${f.app_version ?? "unknown"}`,
    `Report id: ${f.session_id ?? "unknown"}`,
    f.bug_report_id ? `Bug report id: ${f.bug_report_id}` : null,
    `Submission id: ${submissionId}`,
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
      console.warn("[feedback] invalid body:", parsed.error.issues.map((i) => i.path.join(".")).join(","))
      res.status(400).json({ error: "invalid submission" })
      return
    }
    const userAgent = req.headers["user-agent"]?.slice(0, 256)
    const submissionId = randomBytes(4).toString("hex")
    const sent = await mailer.send(
      emailSubject(parsed.data, submissionId),
      emailText(parsed.data, userAgent, submissionId),
    )
    if (sent) res.status(204).end()
    else res.status(502).json({ error: "relay failed" })
  })

  return router
}
