import { reportedErrorLines, scrubReportText } from "@obsidion/front-core"
import { passkeyDiagnosticsText } from "@obsidion/passkey-web"
import type { Network } from "@obsidion/core/constants"
import type { Analytics } from "../lib/analytics"
import type { ErrorModalPayload } from "./errorModal"

export function errorReportText(payload: ErrorModalPayload, network: Network, at: number): string {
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
