/**
 * Rate limiting (plan §4.2). Limiters mounted BEFORE the credential gate are keyed by IP only —
 * the device keyId is caller-supplied and untrusted until the gate verifies it, so keying on it
 * there would let an attacker rotate keyIds to evade the limit. `subjectLimiter` is the
 * counterpart mounted AFTER the gate, keyed on the verified subject, which an attacker cannot
 * rotate for free; it bounds metered-upstream call volume the way the sponsorship quota bounds
 * spend. Every limiter is disabled under IS_TEST_MODE so the local harness isn't throttled.
 *
 * All of these run on express-rate-limit's default in-process store, so N replicas would
 * multiply every budget by N. Both tiers run a single task today; converting the whole file to
 * a shared store is tracked separately.
 */

import rateLimit from "express-rate-limit"
import type { Request, RequestHandler } from "express"

import type { CredentialContext } from "./credential.js"

const ONBOARDING_WINDOW_MS = 15 * 60 * 1000
const ONBOARDING_MAX = 10

/** Strict limiter for mutating onboarding endpoints (sign / sponsor / bundle / bootstrap). */
export function onboardingLimiter(disabled = false): RequestHandler {
  if (disabled) {
    return (_req, _res, next) => next()
  }
  return rateLimit({
    windowMs: ONBOARDING_WINDOW_MS,
    max: ONBOARDING_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.ip || "unknown",
    message: { error: "Too many onboarding requests" },
  })
}

// Deliberately below ONBOARDING_MAX: on the gated routes the subject is the identity worth
// bounding, so it must be what refuses first — an IP refusal arriving earlier would mean the
// budget is really keyed on a rotatable address. One registration spends a single call per
// route, so the headroom here is for retries, not for normal use.
const SUBJECT_WINDOW_MS = 15 * 60 * 1000
const SUBJECT_MAX = 6

/**
 * Post-gate limiter keyed on the credential subject. Requests without a verified subject are
 * skipped rather than lumped together: that only happens under IS_TEST_MODE (where the gate is
 * a pass-through and this limiter is disabled anyway), and keying them all on one bucket would
 * make unrelated callers share a budget.
 */
export function subjectLimiter(disabled = false): RequestHandler {
  if (disabled) {
    return (_req, _res, next) => next()
  }
  const subjectOf = (req: Request): string | undefined =>
    (req as Request & CredentialContext).credentialSubject
  return rateLimit({
    windowMs: SUBJECT_WINDOW_MS,
    max: SUBJECT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => subjectOf(req) === undefined,
    keyGenerator: (req) => subjectOf(req) ?? "unknown",
    message: { error: "Too many sponsored-onboarding requests for this device/user" },
  })
}

const STATUS_WINDOW_MS = 60 * 1000
const STATUS_MAX = 60

/** Limiter for the open chain-derived status route (cache-fronted RPC reads). */
export function statusLimiter(disabled = false): RequestHandler {
  if (disabled) {
    return (_req, _res, next) => next()
  }
  return rateLimit({
    windowMs: STATUS_WINDOW_MS,
    max: STATUS_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.ip || "unknown",
    message: { error: "Too many status requests" },
  })
}

// The receipt route fronts a metered Pimlico call, but the client's detection loop legitimately
// polls it every 5s for as long as a registration is in flight and several users can share one
// IP/NAT — the budget must clear a handful of concurrent registrations. Distinct from
// statusLimiter: the two routes have unrelated legitimate cadences.
const RECEIPT_WINDOW_MS = 60 * 1000
const RECEIPT_MAX = 300

/** Limiter for the open receipt route, sized above the detection poll cadence. */
export function receiptLimiter(disabled = false): RequestHandler {
  if (disabled) {
    return (_req, _res, next) => next()
  }
  return rateLimit({
    windowMs: RECEIPT_WINDOW_MS,
    max: RECEIPT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.ip || "unknown",
    message: { error: "Too many receipt requests" },
  })
}
