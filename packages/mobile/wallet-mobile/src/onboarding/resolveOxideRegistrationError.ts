import { OxideManifestValidationError } from "@obsidion/core/oxide"

import { AccountServiceError } from "../platform/accountService/AccountServiceClient"
import { logger } from "@obsidion/front-core"

/**
 * Map an oxide-registration failure to actionable onboarding copy. The sibling
 * of `resolveCreateError` for the registration leg: onboarding now BLOCKS on the
 * a1 flow, so a failure must surface a steer the user can act on rather than the
 * raw `AccountServiceError` / HTTP / manifest string that `resolveCreateError`
 * would pass through verbatim. Every path returns a message (there is no silent
 * outcome — a failed registration always blocks with retry), so this returns the
 * copy string directly instead of `resolveCreateError`'s tagged union.
 *
 * The buckets mirror the failure surface of `runOxideRegistration` +
 * `useOxideAccountRegistration`:
 *   - offline / aborted transport (fetch `TypeError`, timeout `AbortError`)
 *   - manifest fetch/validation (the pinned dev manifest is unreachable or
 *     malformed) — distinct from a service outage, but the user action is the same
 *   - sponsor / bundler / domain-signer outage (`AccountServiceError` 5xx / 429)
 *   - propagation-lag-ambiguous "may already be registered" (a `409` that
 *     escaped on-chain disambiguation, or the post-bundle Registry read still
 *     resolving to a different owner)
 *   - env-guard misconfiguration (account-service URL absent from the build)
 * The local-vs-server `userOpHash` mismatch (a tampered sponsor response) and the
 * post-verify "no r1 key installed" anomaly deliberately fall through to the generic
 * retry steer: a retry re-derives the SAME account and either self-heals (the name is
 * already ours) or re-attempts cleanly, so no bespoke copy is warranted. Anything
 * unclassified likewise falls back to that steer — never a raw diagnostic string.
 */
export function resolveOxideRegistrationError(err: unknown): string {
  logger.warn("[Onboarding] oxide registration failed:", summarizeError(err))

  if (err instanceof AccountServiceError) {
    if (err.status === 409) return AMBIGUOUS
    if (err.status === 429 || err.status >= 500) return SERVICE_UNAVAILABLE
    return GENERIC
  }

  // fetch rejects with a TypeError on a dropped connection; an
  // AbortController timeout (fetchWithTimeout) rejects with an AbortError.
  if (err instanceof TypeError || matches(err, /network request failed|failed to fetch|network error/i)) {
    return OFFLINE
  }
  if (isNamed(err, "AbortError") || matches(err, /abort/i)) return TIMED_OUT

  if (err instanceof OxideManifestValidationError || matches(err, /oxide manifest/i)) {
    return MANIFEST_UNREACHABLE
  }

  // The post-bundle Registry read still resolves the name to someone else — the
  // op may have landed and just not propagated to the mobile's RPC yet.
  if (matches(err, /userSignup landed but Registry resolves/i)) return AMBIGUOUS

  if (matches(err, /requires ACCOUNT_SERVICE_URL/i)) return NOT_CONFIGURED

  return GENERIC
}

const OFFLINE = "You appear to be offline. Check your connection and try again."
const TIMED_OUT = "Registration timed out. Check your connection and try again."
const SERVICE_UNAVAILABLE =
  "Our registration service is temporarily unavailable. Please try again in a moment."
const AMBIGUOUS =
  "This tag may already be registered. Reopen the app to check — if it isn't yours, try again with a different tag."
const MANIFEST_UNREACHABLE = "Couldn't reach the registration network. Please try again in a moment."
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
