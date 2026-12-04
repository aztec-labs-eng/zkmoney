import { reportedErrorLines, scrubReportText } from "@obsidion/front-core"
import { passkeyDiagnosticsText } from "@obsidion/passkey-web"
import { writeClipboard } from "../ui/parts/hooks"
import type { Network } from "@obsidion/core/constants"
import type { Analytics } from "../lib/analytics"
import type { ErrorModalPayload } from "./errorModal"

/**
 * Plain-text diagnostic blob for clipboard copy, the passkey snapshot's text after it. Its text is
 * scrubbed as a sent report's is, and it names the error and each error it wraps.
 */
function errorReportText(payload: ErrorModalPayload, network: Network, at: number): string {
  const [thrown, ...causes] = payload.error ? reportedErrorLines(payload.error) : []
  const report = [
    "zk.money error report",
    `Title: ${scrubReportText(payload.title)}`,
    `Message: ${scrubReportText(payload.message)}`,
    thrown ? `Thrown: ${thrown}` : null,
    ...causes,
    payload.detail ? `Detail: ${scrubReportText(payload.detail)}` : null,
    payload.context ? `Context: ${payload.context}` : null,
    `Time: ${new Date(at).toISOString()}`,
    `Network: ${network}`,
  ]
    .filter((line): line is string => line !== null)
    .join("\n")
  return payload.diagnostics
    ? `${report}\n\n${passkeyDiagnosticsText(payload.diagnostics)}`
    : report
}

/** Writes the report to the clipboard, stamped `at`. */
export async function copyErrorReport(
  payload: ErrorModalPayload,
  network: Network,
  at: number,
): Promise<void> {
  await writeClipboard(errorReportText(payload, network, at))
}

/**
 * Sends the report to zkmoney-api through the page's usage client (`Usage.report`), which scrubs
 * it and sends only the wallet's own frames. Consent is the user's Report click, NOT the analytics
 * consent gate: during user testing we want the stack even from users who declined analytics.
 * Resolves whether the API accepted it. Demo mode stubs a success without posting, so the Report
 * button still reads "Sent" on a demo walkthrough.
 */
export function sendErrorReport(
  { title, message, error, context, env, diagnostics }: ErrorModalPayload,
  analytics: Pick<Analytics, "usage">,
): Promise<boolean> {
  return analytics.usage.report({
    title,
    message,
    error,
    context,
    env,
    diagnostics,
    origin: window.location.origin,
  })
}
