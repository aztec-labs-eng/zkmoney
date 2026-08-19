import { getConfig } from "../../config/env"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { analyticsUrl, appVersion, sessionId } from "../../lib/analytics"

/** Both external Settings links open in a new tab; the destinations are placeholders until final URLs land. */
export const FAQ_URL = "https://zk.money/faq"
export const FOLLOW_X_URL = "https://x.com/aztecnetwork"

export type FeedbackRating = "good" | "bad"

export const ATTACHMENT_ACCEPT = "image/png,image/jpeg,image/webp,image/gif"
export const ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024

/** Server caps `message` at 2048 chars — enforced on the textareas so a long report never 400s. */
export const REPORT_TEXT_MAX = 2_000

export function validateAttachment(file: { type: string; size: number }): string | null {
  if (!ATTACHMENT_ACCEPT.split(",").includes(file.type)) return "Only images can be attached."
  if (file.size > ATTACHMENT_MAX_BYTES) return "The file is too large — 5 MB max."
  return null
}

/**
 * Both Settings forms submit to zkmoney-api's /error-reports ingest, discriminated by `context`
 * ("feedback" | "bug-report"). Sending is consented by the explicit submit click, NOT the
 * analytics toggle — same rule as the error modal's Report button.
 */
type ReportPayload = {
  title: string
  message: string
  detail?: string
  context: "feedback" | "bug-report"
  session_id: string
  platform: "web"
  app_version: string
}

export function buildFeedbackPayload(input: {
  rating: FeedbackRating | null
  comment: string
}): ReportPayload {
  return {
    title: "User feedback",
    message: input.comment.trim() || "(no comment)",
    detail: `rating: ${input.rating ?? "none"}`,
    context: "feedback",
    session_id: sessionId(),
    platform: "web",
    app_version: appVersion,
  }
}

/**
 * Silent diagnostic context on a bug report: build, network, account identifiers and user agent —
 * never balances or transaction data. The user agent also rides the request headers; it is
 * duplicated here so the stored report is self-contained.
 */
export function bugReportContext(): Record<string, string> {
  const identity = loadWalletIdentity()
  return {
    app_version: appVersion,
    network: getConfig().network,
    tag: identity ? `@${identity.handle}` : "(none)",
    l2_address: identity?.address ?? "(none)",
    user_agent: navigator.userAgent,
  }
}

export function buildBugReportPayload(input: {
  description: string
  attachment?: { name: string; type: string; size: number }
}): ReportPayload {
  const context = {
    ...bugReportContext(),
    ...(input.attachment ? { attachment: input.attachment } : {}),
  }
  return {
    title: "Bug report",
    message: input.description.trim(),
    detail: JSON.stringify(context, null, 2),
    context: "bug-report",
    session_id: sessionId(),
    platform: "web",
    app_version: appVersion,
  }
}

async function postReport(payload: ReportPayload): Promise<boolean> {
  if (!analyticsUrl) return false
  try {
    const res = await fetch(`${analyticsUrl}/error-reports`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    })
    return res.ok
  } catch {
    return false
  }
}

export function submitFeedback(input: {
  rating: FeedbackRating | null
  comment: string
}): Promise<boolean> {
  return postReport(buildFeedbackPayload(input))
}

/**
 * The report itself is a JSON POST (16 kB ingest cap — attachment bytes can't ride it); the file
 * follows as multipart to /bug-attachments, joined by session_id. That endpoint is the backend
 * follow-up (backend handling is out of ULT-683's scope), so a failed upload never fails the
 * submission — the report text and metadata always land.
 */
export async function submitBugReport(input: {
  description: string
  attachment?: File
}): Promise<boolean> {
  const meta = input.attachment
    ? { name: input.attachment.name, type: input.attachment.type, size: input.attachment.size }
    : undefined
  const ok = await postReport(
    buildBugReportPayload({ description: input.description, attachment: meta }),
  )
  if (ok && input.attachment && analyticsUrl) {
    const form = new FormData()
    form.set("session_id", sessionId())
    form.set("file", input.attachment, input.attachment.name)
    try {
      await fetch(`${analyticsUrl}/bug-attachments`, { method: "POST", body: form })
    } catch {
      // Attachment delivery is best-effort until the endpoint exists.
    }
  }
  return ok
}
