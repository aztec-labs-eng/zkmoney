import { getConfig } from "../config/env"
import type { ErrorModalPayload } from "./errorModal"

/**
 * Builds a plain-text diagnostic report and hands it to the system share sheet
 * when the browser has one, else copies it to the clipboard. Returns which
 * path ran so the caller can show "Copied" feedback.
 */
export async function shareErrorReport(payload: ErrorModalPayload): Promise<"shared" | "copied"> {
  const lines = [
    "zk.money error report",
    `Title: ${payload.title}`,
    `Message: ${payload.message}`,
    payload.detail ? `Detail: ${payload.detail}` : null,
    payload.context ? `Context: ${payload.context}` : null,
    `Time: ${new Date().toISOString()}`,
    `Network: ${getConfig().network}`,
  ].filter((line): line is string => line !== null)
  const text = lines.join("\n")
  if (navigator.share) {
    await navigator.share({ text })
    return "shared"
  }
  await navigator.clipboard.writeText(text)
  return "copied"
}
