import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { FixedBugReports } from "@obsidion/front-core"
import type { DemoMode } from "../dev/demoFlag"
import { analyticsUrl, appVersion, type Analytics } from "./analytics"

export type FeedbackPayload = {
  kind: "feedback" | "bug"
  rating?: "good" | "bad"
  text: string
}

/**
 * The network every bug report id this build mints names, and the only one whose fixed ids it reads,
 * so a staging report is never matched against mainnet's list, nor the reverse.
 */
const bugReportNetwork =
  (import.meta.env.VITE_NETWORK as string | undefined) === Network.MAINNET ? "mainnet" : "staging"

/** Where CI publishes this network's fixed ids (.github/scripts/publish-fixed-bug-reports.mjs). */
const FIXED_BUG_REPORTS_URL = `https://raw.githubusercontent.com/aztec-labs-eng/zkmoney-public/fixed-bug-reports/${bugReportNetwork}.json`

/** A random id that names this build's network; only the report's email and this device hold it. */
function mintBugReportId(): string {
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("")
  return `bug-${bugReportNetwork}-${hex}`
}

/**
 * POSTs a settings feedback / bug-report submission to zkmoney-api /feedback, which relays it as
 * email via Mailgun. Consent is the Send click, NOT the analytics consent gate — same rationale as
 * sendErrorReport. Returns whether the relay accepted it. Demo mode stubs a success without
 * posting, so fixture walkthroughs never email anyone.
 */
export async function sendFeedback(
  payload: FeedbackPayload,
  analytics: Pick<Analytics, "reportId">,
  demo: Pick<DemoMode, "active">,
  bugReportId?: string,
): Promise<boolean> {
  if (demo.active()) return true
  if (!analyticsUrl) return false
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
        session_id: analytics.reportId(),
        platform: "web",
        app_version: appVersion,
        bug_report_id: bugReportId,
      }),
    })
    return res.ok
  } catch {
    return false
  }
}

/** The id the report was sent under, which the wallet looks for later; undefined when not sent. */
export async function sendBugReport(
  text: string,
  analytics: Pick<Analytics, "reportId">,
  demo: Pick<DemoMode, "active">,
): Promise<string | undefined> {
  const id = mintBugReportId()
  return (await sendFeedback({ kind: "bug", text }, analytics, demo, id)) ? id : undefined
}

/** The ids among `ids` that this network's published list says are fixed, with when; none on a demo page. */
export const fixedBugReports =
  (demo: Pick<DemoMode, "active">): FixedBugReports =>
  async (ids, signal) => {
    if (demo.active() || ids.length === 0) return []
    const res = await fetch(FIXED_BUG_REPORTS_URL, { signal })
    // Nothing is published before CI's first run.
    if (res.status === 404) return []
    if (!res.ok) throw new WalletError("unknown", `fixed bug reports: ${res.status}`)
    const fixed = (await res.json()) as Partial<Record<string, string>>
    return ids.flatMap((id) => {
      const at = fixed[id]
      return at ? [{ id, fixedAt: Date.parse(at) }] : []
    })
  }
