/**
 * Rate limiting (plan §4.2). Limiters mounted BEFORE the credential gate are keyed by IP only —
 * the device keyId is caller-supplied and untrusted until the gate verifies it, so keying on it
 * there would let an attacker rotate keyIds to evade the limit. `subjectLimiter` is the
 * counterpart mounted AFTER the gate, keyed on the verified subject, which an attacker cannot
 * rotate for free; it bounds metered-upstream call volume the way the sponsorship quota bounds
 * spend. Every limiter is disabled under IS_TEST_MODE so the local harness isn't throttled.
 *
 * Counts live in Postgres (`PgRateLimitStore`), shared across replicas, so scaling the service
 * out does not multiply every budget by the replica count.
 *
 * Namespaces are not interchangeable. The three credential-ISSUING routes (`/attest/key`,
 * `/xauth/start`, `/xauth/session`) each get their own: they run no credential gate, they sit
 * ahead of request validation, and each admitted request does real external work — so a flood of
 * one must not spend the budget another route needs. The three gated routes share one, since the
 * gate backstops them whatever the ceiling.
 *
 * Store failures pass the request through (`passOnStoreError`). A limiter bounds load and cost,
 * so refusing everyone because a counter is unreadable causes a larger outage than the load
 * would; the spend-bearing routes keep the credential gate, the op allowlist, and the
 * fail-CLOSED sponsorship quota during such a blip. That asymmetry with the quota ledger is
 * deliberate: a quota failure risks money, a limiter failure risks load.
 */

import rateLimit from "express-rate-limit"
import type { Request, RequestHandler } from "express"

import type { CredentialContext } from "./credential.js"
import type { PgRateLimitStore } from "./PgRateLimitStore.js"

const ONBOARDING_WINDOW_MS = 15 * 60 * 1000

/**
 * Per credential-issuing route. Honest use spends ~2; the rest is retry headroom. Sized against
 * an attacker hammering one ungated route, not against honest volume.
 */
export const ONBOARDING_OPEN_MAX = 10

/**
 * Shared by the three gated onboarding routes. A fully-retried web registration spends 12 of
 * these (5 initial, then 3 per re-sign cycle up to ESCALATION_MAX_RETRIES), so 40 clears one
 * with room for a second attempt from the same viewer IP.
 */
export const ONBOARDING_GATED_MAX = 40

const SUBJECT_WINDOW_MS = 15 * 60 * 1000

/**
 * Below ONBOARDING_GATED_MAX so a single client exhausts its own subject budget before its own
 * share of the IP budget. This bounds one caller, not a shared address: the IP limiter runs
 * pre-gate, so anyone on the same NAT or viewer IP can spend `onboarding-gated` with requests
 * that never reach the gate, and a legitimate caller then sees an IP refusal with its subject
 * bucket untouched. Bounding a shared address is not something a per-IP budget can do — that is
 * what the subject limiter and the sponsorship quota exist for, once an identity is known.
 *
 * A fully-retried registration spends 8; the sponsorship quota separately caps a subject at 5
 * sponsored ops per 24h, so this bounds burst rather than total.
 */
export const SUBJECT_MAX = 12

const STATUS_WINDOW_MS = 60 * 1000
const STATUS_MAX = 60

// The receipt route fronts a metered Pimlico call, but the client's detection loop legitimately
// polls it every 5s for as long as a registration is in flight and several users can share one
// IP/NAT — the budget must clear a handful of concurrent registrations. Distinct from
// statusLimiter: the two routes have unrelated legitimate cadences.
const RECEIPT_WINDOW_MS = 60 * 1000
const RECEIPT_MAX = 300

const byIp = (req: Request): string => req.ip || "unknown"

const subjectOf = (req: Request): string | undefined =>
  (req as Request & CredentialContext).credentialSubject

/** The limiter handlers, built once so no call site can mint a second budget by accident. */
export interface AccountServiceLimiters {
  openAttest: RequestHandler
  openXAuthStart: RequestHandler
  openXAuthSession: RequestHandler
  onboardingGated: RequestHandler
  subject: RequestHandler
  status: RequestHandler
  receipt: RequestHandler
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
    return {
      openAttest: passThrough,
      openXAuthStart: passThrough,
      openXAuthSession: passThrough,
      onboardingGated: passThrough,
      subject: passThrough,
      status: passThrough,
      receipt: passThrough,
    }
  }

  const build = (
    namespace: string,
    windowMs: number,
    max: number,
    message: string,
    key: (req: Request) => string,
    skip?: (req: Request) => boolean,
  ): RequestHandler =>
    rateLimit({
      windowMs,
      max,
      standardHeaders: true,
      legacyHeaders: false,
      passOnStoreError: true,
      store: store.namespaced(namespace, windowMs),
      keyGenerator: key,
      ...(skip ? { skip } : {}),
      message: { error: message },
    })

  const onboardingMessage = "Too many onboarding requests"
  return {
    openAttest: build(
      "open:attest",
      ONBOARDING_WINDOW_MS,
      ONBOARDING_OPEN_MAX,
      onboardingMessage,
      byIp,
    ),
    openXAuthStart: build(
      "open:xauth-start",
      ONBOARDING_WINDOW_MS,
      ONBOARDING_OPEN_MAX,
      onboardingMessage,
      byIp,
    ),
    openXAuthSession: build(
      "open:xauth-session",
      ONBOARDING_WINDOW_MS,
      ONBOARDING_OPEN_MAX,
      onboardingMessage,
      byIp,
    ),
    onboardingGated: build(
      "onboarding-gated",
      ONBOARDING_WINDOW_MS,
      ONBOARDING_GATED_MAX,
      onboardingMessage,
      byIp,
    ),
    // Requests without a verified subject are skipped rather than lumped together: that only
    // happens under IS_TEST_MODE (where this is a pass-through anyway), and one shared bucket
    // would make unrelated callers spend each other's budget.
    subject: build(
      "subject",
      SUBJECT_WINDOW_MS,
      SUBJECT_MAX,
      "Too many sponsored-onboarding requests for this device/user",
      (req) => subjectOf(req) ?? "unknown",
      (req) => subjectOf(req) === undefined,
    ),
    status: build("status", STATUS_WINDOW_MS, STATUS_MAX, "Too many status requests", byIp),
    receipt: build("receipt", RECEIPT_WINDOW_MS, RECEIPT_MAX, "Too many receipt requests", byIp),
  }
}

/** Pass-through limiters for tests that are not exercising rate limiting. */
export function disabledLimiters(): AccountServiceLimiters {
  return createLimiters(null, true)
}
