import { isDemoMode } from "../dev/demoFlag"
import { analyticsUrl, appVersion, reportId } from "./analytics"

export type ContactChannel = "telegram" | "signal"

export type FeedbackPayload =
  | { kind: "feedback" | "bug"; rating?: "good" | "bad"; text: string }
  | {
      kind: "survey"
      reason: string[]
      keep: string[]
      today: string
      text: string
      tipTag: string
      contact?: { channel: ContactChannel; handle: string }
    }

const trimmed = (value: string, max: number) => value.trim().slice(0, max) || undefined

/**
 * POSTs a feedback, bug-report or survey submission to zkmoney-api /feedback, which relays it as
 * email via Mailgun. Consent is the Send click, NOT the analytics consent gate — same rationale as
 * sendErrorReport. Returns whether the relay accepted it. Demo mode stubs a success without
 * posting, so fixture walkthroughs never email anyone.
 */
export async function sendFeedback(payload: FeedbackPayload): Promise<boolean> {
  if (isDemoMode()) return true
  if (!analyticsUrl) return false
  const answers =
    payload.kind === "survey"
      ? {
          reason: payload.reason.length ? payload.reason : undefined,
          keep: payload.keep.length ? payload.keep : undefined,
          today: trimmed(payload.today, 2_048),
          tip_tag: trimmed(payload.tipTag, 64),
          contact_channel: payload.contact?.channel,
          contact_handle: payload.contact && trimmed(payload.contact.handle, 64),
        }
      : { rating: payload.rating }
  try {
    const res = await fetch(`${analyticsUrl}/feedback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: payload.kind,
        ...answers,
        text: trimmed(payload.text, 4_096),
        // Report-scoped id, NOT the analytics id: free text may carry raw tags/addresses, and
        // sharing the analytics id would let one submission de-anonymize the whole event stream.
        session_id: reportId(),
        platform: "web",
        app_version: appVersion,
      }),
    })
    return res.ok
  } catch {
    return false
  }
}
