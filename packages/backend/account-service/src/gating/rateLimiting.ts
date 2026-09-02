/**
 * Rate limiting ahead of `/domain/sign`. Keyed by IP: the device keyId is caller-supplied and
 * untrusted until the credential gate verifies it, so keying on it here would let an attacker
 * rotate keyIds to evade the limit.
 *
 * The budget buys distinct names, not requests. A viewer coming back for the name its IP was
 * already charged for — a re-issued claim, a reload, a resumed ceremony — rides free, so no client
 * can lock itself out of its own registration. A body carrying no usable name is charged every
 * time, or a malformed flood would be free after its first request.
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

const ONBOARDING_WINDOW_MS = 10 * 60 * 1000

/** Distinct names one viewer IP may sign for per window. Retries of a charged name are free. */
export const ONBOARDING_GATED_MAX = 2

/** The `nameHash` shape `/domain/sign` takes. The limiter and the route schema must agree on it. */
export const NAME_HASH_HEX = /^0x[0-9a-fA-F]{64}$/

/** Names an IP has been charged for. Its own namespace, so it never collides with a budget. */
const NAME_CHARGES = "onboarding-name-ip"

const byIp = (req: Request): string => req.ip || "unknown"

/** The claimed name, when the body carries one the route would accept. */
const claimedName = (req: Request): string | null => {
  const nameHash: unknown = (req.body as { nameHash?: unknown } | null | undefined)?.nameHash
  return typeof nameHash === "string" && NAME_HASH_HEX.test(nameHash)
    ? nameHash.toLowerCase()
    : null
}

/**
 * The per-name charge: `alreadyCharged` waives a name this IP has paid for, `mark` records the
 * charge. Marking runs only where the limiter admitted the request, so a name it refused is never
 * recorded as paid — otherwise every refusal could be replayed straight past the budget.
 */
function perNameCharge(store: PgRateLimitStore, windowMs: number) {
  const key = (req: Request, name: string) => `${byIp(req)}|${name}`

  const alreadyCharged = async (req: Request): Promise<boolean> => {
    const name = claimedName(req)
    if (!name) return false
    // An unreadable mark charges the request: a rejecting `skip` would 500 it instead, and the
    // budget's own store is failing too, so `passOnStoreError` still lets it through.
    return store.isMarked(NAME_CHARGES, key(req, name)).catch(() => false)
  }

  const mark: RequestHandler = async (req, _res, next) => {
    const name = claimedName(req)
    if (name) await store.mark(NAME_CHARGES, key(req, name), windowMs).catch(() => {})
    next()
  }

  return { alreadyCharged, mark }
}

/** The limiter answers its own refusal and never calls `next`, so only admitted requests charge. */
const chargeOnAdmit =
  (limiter: RequestHandler, mark: RequestHandler): RequestHandler =>
  (req, res, next) =>
    limiter(req, res, (err?: unknown) => (err ? next(err) : mark(req, res, next)))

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
    skip?: (req: Request) => Promise<boolean>,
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
      ...(skip ? { skip } : {}),
    })

  const charge = perNameCharge(store, ONBOARDING_WINDOW_MS)

  return {
    onboardingGated: chargeOnAdmit(
      build(
        "onboarding-gated",
        ONBOARDING_WINDOW_MS,
        ONBOARDING_GATED_MAX,
        "Too many onboarding requests",
        byIp,
        charge.alreadyCharged,
      ),
      charge.mark,
    ),
  }
}

/** Pass-through limiters for tests that are not exercising rate limiting. */
export function disabledLimiters(): AccountServiceLimiters {
  return createLimiters(null, true)
}
