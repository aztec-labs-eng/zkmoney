/**
 * Rate limiting (plan §4.2). The pre-gate limiter is keyed by IP only — the
 * device keyId is caller-supplied and untrusted until the App-Attest gate
 * verifies it, so keying on it would let an attacker rotate keyIds to evade the
 * limit. The per-attested-device quota (the real Sybil backstop) belongs after
 * the gate and is future work. Disabled under IS_TEST_MODE so the local harness
 * isn't throttled.
 */

import rateLimit from "express-rate-limit"
import type { RequestHandler } from "express"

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

const STATUS_WINDOW_MS = 60 * 1000
const STATUS_MAX = 60

/**
 * Laxer limiter for the read-only status poll — deliberately separate so client polling can
 * never consume the mutating-endpoint budget, while still bounding per-IP RPC amplification.
 */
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
