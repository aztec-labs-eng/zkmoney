/**
 * Campaign error reports (ULT-774) — the wallet's zkmoney-api /error-reports pipe, reused rather
 * than standing up a second one. Consent is the Report click itself. Reports carry a
 * campaign-local id (`lcw.rid`): reports correlate with each other, never with the identifier-free
 * event pings — the same never-joinable rule as the wallet's report id.
 */
import { type PasskeyReportEnv, passkeyReportEnvFor } from "@obsidion/passkey-web"
import { postUsage } from "./metrics"
import { passkeyTelemetry } from "./passkeyTelemetry"

/** Closed context vocabulary — a triage label, never free text. */
export type CampaignReportContext =
  | "campaign:reserve" // passkey ceremony + reserve proxy failures
  | "campaign:eligibility" // Merkle download, local check, proving, claim submit
  | "campaign:queue" // queue-page engagement failures (rewards, email enrollment)
  | "campaign:push" // VAPID subscription failures

const REPORT_ID_KEY = "lcw.rid"
let memoryReportId: string | null = null

/** Persistent random id for the report stream alone. Storage failure degrades to a page-lifetime
 * id rather than blocking the report. */
function campaignReportId(): string {
  try {
    const existing = localStorage.getItem(REPORT_ID_KEY)
    if (existing) return existing
    const minted = crypto.randomUUID()
    localStorage.setItem(REPORT_ID_KEY, minted)
    return minted
  } catch {
    memoryReportId ??= crypto.randomUUID()
    return memoryReportId
  }
}

/** Fire-and-forget: the /svc/usage proxy never exposes the response cross-origin, so dispatch is
 * the only observable outcome. */
export function sendCampaignErrorReport(input: {
  context: CampaignReportContext
  title: string
  error: unknown
}): void {
  const raw = input.error
  const message =
    raw instanceof Error ? raw.message : typeof raw === "string" ? raw : "unknown error"
  const detail = raw instanceof Error && raw.stack ? raw.stack : undefined
  postUsage("/error-reports", {
    title: input.title.slice(0, 128),
    message: (message || "unknown error").slice(0, 2048),
    detail: detail?.slice(0, 8192),
    context: input.context,
    session_id: campaignReportId(),
    platform: "campaign-web",
    app_version: "1",
    env: reportEnv(),
  })
}

/** The report posts whether or not the device can be described. */
function reportEnv(): PasskeyReportEnv | undefined {
  try {
    return passkeyReportEnvFor(passkeyTelemetry.snapshot())
  } catch {
    return undefined
  }
}
