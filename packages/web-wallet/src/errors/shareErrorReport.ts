import { getConfig } from "../config/env"
import type { ErrorModalPayload } from "./errorModal"

/** Plain-text diagnostic blob for clipboard copy. */
export function errorReportText(payload: ErrorModalPayload): string {
  return [
    "zk.money error report",
    `Title: ${payload.title}`,
    `Message: ${payload.message}`,
    payload.detail ? `Detail: ${payload.detail}` : null,
    payload.context ? `Context: ${payload.context}` : null,
    `Time: ${new Date().toISOString()}`,
    `Network: ${getConfig().network}`,
  ]
    .filter((line): line is string => line !== null)
    .join("\n")
}

/** Writes the report to the clipboard. */
export async function copyErrorReport(payload: ErrorModalPayload): Promise<void> {
  await navigator.clipboard.writeText(errorReportText(payload))
}
