import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import type { Mailer } from "../mailgun.js"
import { viewerKey } from "./events.js"

/**
 * Settings feedback and bug-report sheets, and the Home user survey. Email-only — no table: unlike
 * error reports these are read by humans, not queried. Free text is size-capped, not
 * shape-validated. Rating-only feedback is valid; bug reports need text; a survey needs an answer,
 * and a follow-up channel needs a handle.
 */
export const FeedbackSchema = z
  .object({
    kind: z.enum(["feedback", "bug", "survey"]),
    rating: z.enum(["good", "bad"]).optional(),
    text: z.string().max(4_096).optional(),
    reason: z.array(z.string().max(64)).max(12).optional(),
    keep: z.array(z.string().max(64)).max(12).optional(),
    today: z.string().max(2_048).optional(),
    tip_tag: z.string().max(64).optional(),
    contact_channel: z.enum(["telegram", "signal"]).optional(),
    contact_handle: z.string().max(64).optional(),
    session_id: z.string().max(64).optional(),
    platform: z.string().max(32).optional(),
    // 64 chars: deployed builds bake the full 40-char commit SHA, not a semver.
    app_version: z.string().max(64).optional(),
  })
  .refine(
    (f) => {
      if (f.kind === "bug") return !!f.text?.trim()
      if (f.kind === "feedback") return !!f.rating || !!f.text?.trim()
      return !!(f.reason?.length || f.keep?.length || f.today?.trim() || f.text?.trim())
    },
    { message: "empty submission" },
  )
  .refine((f) => !f.contact_channel || !!f.contact_handle?.trim(), {
    message: "contact channel without handle",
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
  if (f.kind === "survey") return `[zk.money] Survey${f.contact_channel ? " — interview lead" : ""}`
  return `[zk.money] Feedback${f.rating ? ` — ${f.rating}` : ""}`
}

export function emailText(f: Feedback, userAgent: string | undefined): string {
  const answer = (label: string, value: string | undefined) =>
    value?.trim() ? `${label}:\n${value.trim()}` : null
  return [
    f.rating ? `Rating: ${f.rating}` : null,
    f.reason?.length ? `Why they came: ${f.reason.join(", ")}` : null,
    f.keep?.length ? `What would keep them: ${f.keep.join(", ")}` : null,
    answer("The app today", f.today),
    answer(f.kind === "survey" ? "Anything else" : "Message", f.text),
    f.tip_tag?.trim() ? `Tip to: ${f.tip_tag.trim()}` : null,
    f.contact_channel ? `Interview: ${f.contact_channel} ${f.contact_handle?.trim()}` : null,
    "—",
    `Platform: ${f.platform ?? "unknown"}`,
    `App version: ${f.app_version ?? "unknown"}`,
    `Report id: ${f.session_id ?? "unknown"}`,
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
