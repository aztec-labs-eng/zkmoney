import { OxideManifestValidationError } from "@obsidion/core/oxide"

import { AccountServiceError, claimRefusalReason } from "@obsidion/front-core"
import { logger } from "@/utils/logger"

/**
 * Map an oxide-registration failure to actionable onboarding copy. The sibling
 * of `resolveCreateError` for the registration leg: a throw out of the foreground
 * session leaves the user with no tag, so it must surface a steer they can act on
 * rather than the raw `AccountServiceError` / HTTP / manifest string that
 * `resolveCreateError` would pass through verbatim. Every path returns a message,
 * so this returns the copy string directly instead of `resolveCreateError`'s
 * tagged union.
 *
 * The buckets mirror the session's foreground failure surface (`signDomain`,
 * `sponsor`, the bundle POST) plus `useOxideAccountRegistration`'s env wiring:
 *   - offline / aborted transport (fetch `TypeError`, timeout `AbortError`)
 *   - manifest fetch/validation (the pinned dev manifest is unreachable or
 *     malformed) — distinct from a service outage, but the user action is the same
 *   - sponsor / bundler / domain-signer outage (`AccountServiceError` 5xx / 429)
 *   - propagation-lag-ambiguous "may already be registered" (a `409` that escaped
 *     on-chain disambiguation)
 *   - env-guard misconfiguration (account-service URL absent from the build)
 * Inclusion never fails here — a submitted op is carried by the resume tick, and
 * `pending_ambiguous` / `needs_credentials` are results, not throws. Anything
 * unclassified falls back to the generic retry steer, never a raw diagnostic string.
 */
export function resolveOxideRegistrationError(err: unknown): string {
  logger.warn("[Onboarding] oxide registration failed:", summarizeError(err))

  if (err instanceof AccountServiceError) {
    if (err.status === 409) {
      // The claim ledger's typed refusals are all wait-and-retry states on OUR OWN earlier
      // attempt — steering the user to a different tag here would abandon a name they hold.
      const reason = claimRefusalReason(err)
      if (reason === "claim_inflight" || reason === "claim_superseded") return CLAIM_IN_FLIGHT
      if (reason === "claim_conflict") return CLAIM_HELD
      return AMBIGUOUS
    }
    if (err.status === 429 || err.status >= 500) return SERVICE_UNAVAILABLE
    return GENERIC
  }

  // fetch rejects with a TypeError on a dropped connection; an
  // AbortController timeout (fetchWithTimeout) rejects with an AbortError.
  if (
    err instanceof TypeError ||
    matches(err, /network request failed|failed to fetch|network error/i)
  ) {
    return OFFLINE
  }
  if (isNamed(err, "AbortError") || matches(err, /abort/i)) return TIMED_OUT

  if (err instanceof OxideManifestValidationError || matches(err, /oxide manifest/i)) {
    return MANIFEST_UNREACHABLE
  }

  if (matches(err, /requires ACCOUNT_SERVICE_URL/i)) return NOT_CONFIGURED

  return GENERIC
}

const OFFLINE = "You appear to be offline. Check your connection and try again."
const TIMED_OUT = "Registration timed out. Check your connection and try again."
const SERVICE_UNAVAILABLE =
  "Our registration service is temporarily unavailable. Please try again in a moment."
const AMBIGUOUS =
  "This tag may already be registered. Reopen the app to check — if it isn't yours, try again with a different tag."
const CLAIM_IN_FLIGHT =
  "We're still finishing your earlier attempt for this tag. Wait a moment and try again."
const CLAIM_HELD =
  "An earlier attempt from this device still holds this tag. Try again in about an hour, or pick a different tag."
const MANIFEST_UNREACHABLE =
  "Couldn't reach the registration network. Please try again in a moment."
const NOT_CONFIGURED = "Registration isn't configured on this build."
const GENERIC = "Couldn't register your tag. Please try again."

function matches(err: unknown, pattern: RegExp): boolean {
  return err instanceof Error && pattern.test(err.message)
}

function isNamed(err: unknown, name: string): boolean {
  return err instanceof Error && err.name === name
}

function summarizeError(err: unknown): unknown {
  if (err instanceof AccountServiceError) {
    return {
      name: err.name,
      status: err.status,
      message: err.message,
      body: err.body,
    }
  }
  if (err instanceof Error) {
    return { name: err.name, message: err.message, stack: err.stack }
  }
  return err
}
