/**
 * Recovery-status sanitization. `useAccount.recoverSigningKey` streams raw
 * status strings, including `"Recovery failed: <internal SDK error>"` on
 * rejection. Internal error messages (`"SponsorFPC address not found"`,
 * `"Master secret key not available"`, Aztec contract revert strings, etc.)
 * are not user-facing copy. This helper maps known failure substrings to
 * user-friendly strings and caps unknown failures at a generic fallback.
 *
 * Progress messages pass through unchanged.
 */
export function sanitizeRecoveryStatus(raw: string): string {
  if (!raw) return ""
  if (!raw.startsWith("Recovery failed")) return raw

  const lower = raw.toLowerCase()

  if (lower.includes("master secret key not available")) {
    return "Recovery failed — your secret key isn't accessible. Please contact support."
  }
  if (lower.includes("sponsorfpc address not found")) {
    return "Recovery failed — a temporary service issue. Please try again in a moment."
  }
  if (lower.includes("wallet not found") || lower.includes("account not found")) {
    return "Recovery failed — please restart the app and try again."
  }
  if (lower.includes("network") || lower.includes("fetch")) {
    return "Recovery failed — please check your connection and try again."
  }

  // Unknown failure — strip the internal error suffix.
  return "Recovery failed — please try again."
}
