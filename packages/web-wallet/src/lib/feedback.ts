import { WalletError } from "@obsidion/core/errors"
import type { FixedBugReports } from "@obsidion/front-core"
import { isDemoMode } from "../dev/demoFlag"
import { analyticsUrl, appVersion, reportId } from "./analytics"

export type FeedbackPayload = {
  kind: "feedback" | "bug"
  rating?: "good" | "bad"
  text: string
}

const post = (path: string, body: unknown, signal?: AbortSignal) =>
  fetch(`${analyticsUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  })

/**
 * POSTs a settings feedback / bug-report submission to zkmoney-api /feedback, which relays it as
 * email via Mailgun. Consent is the Send click, NOT the analytics consent gate — same rationale as
 * sendErrorReport. Resolves to whether the relay accepted it; for a bug report, to the id the API
 * gave it, which the wallet asks about later. Demo mode stubs a success without posting, so fixture
 * walkthroughs never email anyone.
 */
async function submit(payload: FeedbackPayload): Promise<Response | "demo" | undefined> {
  if (isDemoMode()) return "demo"
  if (!analyticsUrl) return undefined
  try {
    return await post("/feedback", {
      kind: payload.kind,
      rating: payload.rating,
      text: payload.text.trim().slice(0, 4_096) || undefined,
      // Report-scoped id, NOT the analytics id: free text may carry raw tags/addresses, and
      // sharing the analytics id would let one submission de-anonymize the whole event stream.
      session_id: reportId(),
      platform: "web",
      app_version: appVersion,
    })
  } catch {
    return undefined
  }
}

export async function sendFeedback(payload: FeedbackPayload): Promise<boolean> {
  const res = await submit(payload)
  return res === "demo" || !!res?.ok
}

/** The id the API gave the report, or undefined when it was not sent. */
export async function sendBugReport(text: string): Promise<string | undefined> {
  const res = await submit({ kind: "bug", text })
  if (res === "demo") return `demo-${crypto.randomUUID()}`
  if (!res?.ok) return undefined
  try {
    const { id } = (await res.json()) as { id?: unknown }
    return typeof id === "string" ? id : undefined
  } catch {
    return undefined
  }
}

/** Asks this network's API which of the reports it gave `ids` the team marked fixed. */
export const fixedBugReports: FixedBugReports = async (ids, signal) => {
  if (isDemoMode() || !analyticsUrl || ids.length === 0) return []
  const res = await post("/bug-reports/status", { ids }, signal)
  if (!res.ok) throw new WalletError("unknown", `bug report status: ${res.status}`)
  const { fixed } = (await res.json()) as { fixed: { id: string; fixed_at: string }[] }
  return fixed.map(({ id, fixed_at }) => ({ id, fixedAt: Date.parse(fixed_at) }))
}
