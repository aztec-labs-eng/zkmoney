import { isDemoMode } from "../dev/demoFlag"
import { analyticsUrl, appVersion, fireEvent, reportId } from "./analytics"

export type FeedbackPayload = {
  kind: "feedback" | "bug"
  rating?: "good" | "bad"
  text: string
}

/**
 * Why a submission did not land. `unavailable` is a build with no relay configured: the desktop app
 * and local builds leave `VITE_ZKMONEY_API_URL` empty. `rejected` carries the relay's status;
 * `network` is a fetch that never got an answer.
 */
export type FeedbackResult =
  | { ok: true }
  | { ok: false; reason: "unavailable" }
  | { ok: false; reason: "rejected"; status: number }
  | { ok: false; reason: "network" }

/** A build that cannot relay feedback at all, so the form says so instead of failing on Send. */
export function feedbackUnavailable(): boolean {
  return !isDemoMode() && !analyticsUrl
}

/**
 * POSTs a settings feedback / bug-report submission to zkmoney-api /feedback, which relays it as
 * email via Mailgun. Consent is the Send click, NOT the analytics consent gate — same rationale as
 * sendErrorReport. Demo mode stubs a success without posting, so fixture walkthroughs never email
 * anyone. A failure is counted so a broken relay shows up in telemetry rather than only in Discord.
 */
export async function sendFeedback(payload: FeedbackPayload): Promise<FeedbackResult> {
  if (isDemoMode()) return { ok: true }
  if (!analyticsUrl) return { ok: false, reason: "unavailable" }
  let result: FeedbackResult
  try {
    const res = await fetch(`${analyticsUrl}/feedback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: payload.kind,
        rating: payload.rating,
        text: payload.text.trim().slice(0, 4_096) || undefined,
        // Report-scoped id, NOT the analytics id: free text may carry raw tags/addresses, and
        // sharing the analytics id would let one submission de-anonymize the whole event stream.
        session_id: reportId(),
        platform: "web",
        app_version: appVersion,
      }),
    })
    result = res.ok ? { ok: true } : { ok: false, reason: "rejected", status: res.status }
  } catch {
    result = { ok: false, reason: "network" }
  }
  if (!result.ok) {
    fireEvent("action_failed", {
      action: "send_feedback",
      code: result.reason === "rejected" ? "relay_rejected" : "relay_unreachable",
      http_status: result.reason === "rejected" ? result.status : undefined,
    })
  }
  return result
}
