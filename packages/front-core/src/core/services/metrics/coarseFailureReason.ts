import type { MetricsFailureReason } from "./types.js"

/**
 * Bucket a local error message into a coarse, allowlisted reason. The message
 * itself never leaves the device — only the bucket name does.
 */
export function coarseFailureReason(message: string | undefined | null): MetricsFailureReason {
  if (!message) return "unknown"
  if (/cancel/i.test(message)) return "user_cancelled"
  if (/timeout|timed?\s*out/i.test(message)) return "timeout"
  if (/network|fetch|connection|offline|socket/i.test(message)) return "network"
  if (/prov(e|ing)|proof|circuit|witness/i.test(message)) return "proving"
  if (/insufficient|balance|not enough/i.test(message)) return "insufficient_funds"
  if (/reject|denied|refused/i.test(message)) return "rejected"
  return "unknown"
}
