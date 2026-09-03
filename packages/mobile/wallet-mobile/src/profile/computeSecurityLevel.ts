import { SecurityLevel, SecurityLevelSignals } from "./types"

/**
 * Derives the overall security level from individual signals. Optionally
 * honors a dev-only override (used for SwiftUI preview / QA parity) — when
 * provided, the override wins and the raw signals still flow to the caller
 * so per-row `needsAttention` indicators reflect real state.
 */
export function computeSecurityLevel(
  signals: SecurityLevelSignals,
  override?: SecurityLevel | null,
): SecurityLevel {
  if (override) return override

  if (!signals.passkeyEnrolled) return "low"
  return signals.secretKeyBackup ? "high" : "medium"
}
