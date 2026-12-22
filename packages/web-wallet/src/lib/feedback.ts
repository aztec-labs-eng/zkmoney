import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { FixedBugReports } from "@obsidion/wallet-features/flows/settings/bugReportChecks"
import type { DemoMode } from "../dev/demoFlag"
import { analyticsUrl, appVersion, type Analytics } from "./analytics"

export type FeedbackPayload = {
  kind: "feedback" | "bug"
  rating?: "good" | "bad"
  text: string
}

const mailedText = (text: string) => text.trim().slice(0, 4_096)

const bugReportNetwork = (network: Network) => (network === Network.MAINNET ? "mainnet" : "staging")

const FIXED_BUG_REPORTS_URL =
  "https://raw.githubusercontent.com/aztec-labs-eng/zkmoney/fixed-bug-reports"

function mintBugReportId(network: Network): string {
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("")
  return `bug-${bugReportNetwork(network)}-${hex}`
}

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
        text: mailedText(payload.text) || undefined,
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

export async function sendBugReport(
  text: string,
  analytics: Pick<Analytics, "reportId">,
  demo: Pick<DemoMode, "active">,
  network: Network,
): Promise<{ id: string; text: string } | undefined> {
  const report = { id: mintBugReportId(network), text: mailedText(text) }
  const sent = await sendFeedback({ kind: "bug", text: report.text }, analytics, demo, report.id)
  return sent ? report : undefined
}

export const fixedBugReports =
  (demo: Pick<DemoMode, "active">, network: Network): FixedBugReports =>
  async (signal) => {
    if (demo.active()) return {}
    const unread = (e: unknown) =>
      new WalletError(signal.aborted ? "aborted" : "bugReport.fixesUnread", "fixed bug reports", {
        cause: e,
      })
    const res = await fetch(`${FIXED_BUG_REPORTS_URL}/${bugReportNetwork(network)}.json`, {
      signal,
    }).catch((e: unknown) => {
      throw unread(e)
    })
    if (res.status === 404) return {}
    if (!res.ok) throw new WalletError("bugReport.fixesUnread", `fixed bug reports: ${res.status}`)
    const body: unknown = await res.json().catch((e: unknown) => {
      throw unread(e)
    })
    if (typeof body !== "object" || body === null || Array.isArray(body))
      throw new WalletError("bugReport.fixesUnread", "fixed bug reports: not an object")
    return Object.fromEntries(
      Object.entries(body).flatMap(([id, at]) => {
        const ms = typeof at === "string" ? Date.parse(at) : Number.NaN
        return Number.isFinite(ms) ? [[id, ms] as const] : []
      }),
    )
  }
