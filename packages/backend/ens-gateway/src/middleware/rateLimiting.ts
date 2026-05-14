/**
 * Rate limiting middleware for ens-gateway public endpoints.
 *
 * Applied uniformly to all resolver endpoints (/resolve-l2, /resolve-owner,
 * /resolve-xmtp) and separately to /register-tag. Configurable disable for
 * IS_TEST_MODE so local tests are not throttled.
 *
 * Baseline values match the retiring xmtp-registry service's own limits
 * (60 req/min/IP on resolve, 10/15min/IP on register) so the consolidated
 * endpoint at minimum matches the surface it replaces. Anti-abuse bar beyond
 * that is tracked in futurework (see
 * docs/futurework/2026-04-20-xmtp-identity-consolidation-review-findings.md
 * item 7).
 */

import rateLimit, { type RateLimitRequestHandler } from "express-rate-limit"
import type { RequestHandler } from "express"

const RESOLVER_WINDOW_MS = 60 * 1000
const RESOLVER_MAX = 60

const REGISTER_WINDOW_MS = 15 * 60 * 1000
const REGISTER_MAX = 10

/** 60 requests / minute / IP. Applied to all resolver endpoints. */
export function resolverLimiter(disabled: boolean = false): RequestHandler | RateLimitRequestHandler {
  if (disabled) {
    return (_req, _res, next) => next()
  }
  return rateLimit({
    windowMs: RESOLVER_WINDOW_MS,
    max: RESOLVER_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many resolver requests" },
  })
}

/** 10 requests / 15min / IP. Applied to /register-tag and /update-tag. */
export function registerLimiter(disabled: boolean = false): RequestHandler | RateLimitRequestHandler {
  if (disabled) {
    return (_req, _res, next) => next()
  }
  return rateLimit({
    windowMs: REGISTER_WINDOW_MS,
    max: REGISTER_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many registration requests" },
  })
}
