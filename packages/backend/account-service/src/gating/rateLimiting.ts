/**
 * Rate limiting ahead of `/domain/sign`. Keyed by IP: the device keyId is caller-supplied and
 * untrusted until the credential gate verifies it, so keying on it here would let an attacker
 * rotate keyIds to evade the limit.
 *
 * Counts live in Postgres (`PgRateLimitStore`), shared across replicas, so scaling the service out
 * does not multiply the budget by the replica count. Disabled under IS_TEST_MODE so the local
 * harness isn't throttled.
 *
 * Store failures pass the request through (`passOnStoreError`): a limiter bounds load, so refusing
 * everyone because a counter is unreadable causes a larger outage than the load would.
 */

import rateLimit from "express-rate-limit"
import type { Request, RequestHandler } from "express"

import type { PgRateLimitStore } from "./PgRateLimitStore.js"

const ONBOARDING_WINDOW_MS = 15 * 60 * 1000

/**
 * A fully-retried registration spends a handful of these (initial sign + a retry per re-issue
 * cycle), so this clears one with room for a second attempt from the same viewer IP.
 */
export const ONBOARDING_GATED_MAX = 40

const byIp = (req: Request): string => req.ip || "unknown"

/** The limiter handlers, built once so no call site can mint a second budget by accident. */
export interface AccountServiceLimiters {
  onboardingGated: RequestHandler
}

const passThrough: RequestHandler = (_req, _res, next) => next()

/**
 * Build every limiter against one shared store. Each gets its own Store object and namespace:
 * express-rate-limit only logs its store-reuse and double-count validation failures, so sharing
 * one object or one prefix would degrade silently rather than fail.
 */
export function createLimiters(
  store: PgRateLimitStore | null,
  disabled = false,
): AccountServiceLimiters {
  if (disabled || !store) {
    return { onboardingGated: passThrough }
  }

  const build = (
    namespace: string,
    windowMs: number,
    max: number,
    message: string,
    key: (req: Request) => string,
  ): RequestHandler =>
    rateLimit({
      windowMs,
      max,
      standardHeaders: true,
      legacyHeaders: false,
      passOnStoreError: true,
      store: store.namespaced(namespace, windowMs),
      keyGenerator: key,
      message: { error: message },
    })

  return {
    onboardingGated: build(
      "onboarding-gated",
      ONBOARDING_WINDOW_MS,
      ONBOARDING_GATED_MAX,
      "Too many onboarding requests",
      byIp,
    ),
  }
}

/** Pass-through limiters for tests that are not exercising rate limiting. */
export function disabledLimiters(): AccountServiceLimiters {
  return createLimiters(null, true)
}
