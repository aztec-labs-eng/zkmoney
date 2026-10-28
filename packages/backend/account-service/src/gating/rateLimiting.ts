/**
 * Rate limiting ahead of `/domain/sign`, `/domain/reservation` and the unauthenticated `GET /domain/available`.
 * Keyed by viewer address: the device keyId is caller-supplied and untrusted until the credential gate verifies it,
 * so keying on it here would let an attacker rotate keyIds to evade the limit.
 *
 * Two ceilings, both keyed the same way. The name budget buys distinct names: a viewer coming back
 * for the name it already paid for — a re-issued claim, a reload, a resumed ceremony — rides free,
 * so no client can lock itself out of its own registration. A body carrying no usable name is charged
 * every time, or a malformed flood would be free after its first request.
 *
 * Riding free must not mean unlimited, though: every request past the name budget still does
 * credential recovery, an L1 clock read, policy and claim-ledger work, and terms signing. So a
 * plain per-request ceiling sits in front and always applies. The name budget governs how many
 * names may be attempted; the request ceiling governs how hard any of them may be retried.
 *
 * Counts live in Postgres (`PgRateLimitStore`), shared across replicas, so scaling the service out
 * does not multiply the budget by the replica count. Disabled under IS_TEST_MODE so the local
 * harness isn't throttled.
 *
 * Store failures pass the request through (`passOnStoreError`): a limiter bounds load, so refusing
 * everyone because a counter is unreadable causes a larger outage than the load would.
 */

import { timingSafeEqual } from "crypto"

import rateLimit, { MemoryStore } from "express-rate-limit"
import type { Request, RequestHandler } from "express"
import ipaddr from "ipaddr.js"
import { PROXY_TOKEN_HEADER, VIEWER_IP_HEADER } from "@obsidion/core/constants"

import type { PgRateLimitStore } from "./PgRateLimitStore.js"

const ONBOARDING_WINDOW_MS = 10 * 60 * 1000

/** Distinct names one viewer may sign for per window. Retries of a charged name are free. */
export const ONBOARDING_GATED_MAX = 3

/** Requests one viewer may make per window whatever names they name. Generous next to the name
 * budget, because its job is only to bound the work a free retry can repeat. */
export const ONBOARDING_REQUEST_MAX = 100

/** Availability probes one viewer may make per minute. Typing a tag probes per keystroke pause, so this is loose; it
 * bounds the L1 clock and ledger-pool reads each probe costs. */
export const AVAILABILITY_MAX = 60

/** Draws one viewer may make per onboarding window. A wallet draws once per entry; this covers
 * re-entries behind a shared address, and bounds the registry reads a draw makes for each name. */
export const DRAW_MAX = 10

/** Draws one replica serves per minute from all viewers. Held in memory, so it bounds the registry
 * reads and held names a replica creates even while the shared limiter store is down. */
export const DRAW_REPLICA_MAX = 300

/** Invite requests one viewer may make per onboarding window, each route on its own budget. Status
 * is polled while a referral is pending, so it gets the most room. */
export const INVITE_CODE_MAX = 20
export const INVITE_ATTRIBUTE_MAX = 10
export const INVITE_STATUS_MAX = 40
/** Past-user claims one viewer may make per onboarding window. Each runs a proof verification. */
export const PAST_USER_MAX = 10
/** Pot-key publishes one viewer may make per onboarding window. A wallet publishes once. */
export const POT_KEY_PUBLISH_MAX = 10
/** Pot-key lookups one viewer may make per minute. Opening a pot form reads one per member. */
export const POT_KEY_LOOKUP_MAX = 120

/** The `nameHash` shape `/domain/sign` takes. The limiter and the route schema must agree on it. */
export const NAME_HASH_HEX = /^0x[0-9a-fA-F]{64}$/

/** Names a viewer has been charged for. Its own namespace, so it never collides with a budget. */
const NAME_CHARGES = "onboarding-name-ip"

/** Headers a trusted server-side caller uses to name the viewer it is acting for. */
export { PROXY_TOKEN_HEADER, VIEWER_IP_HEADER }

function presentedToken(req: Request, expected: string): boolean {
  const presented = req.header(PROXY_TOKEN_HEADER) ?? ""
  if (!expected || presented.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(presented), Buffer.from(expected))
}

/**
 * Who to charge. Normally the socket peer Express resolved through `trust proxy`.
 *
 * The campaign reaches `/domain/sign` server-side, so its own egress address is the peer and every
 * campaign visitor would share one budget. It names the real viewer instead — but only a caller
 * holding the shared proxy token may, because the header is otherwise trivially forged. This does
 * not lean on counting forwarding hops: an `x-forwarded-for` written by the campaign is appended to
 * by CloudFront and the ALB, so `trust proxy 2` resolves the campaign's Lambda, not the viewer.
 */
const viewerKey =
  (trustedProxyToken: string) =>
  (req: Request): string => {
    if (trustedProxyToken && presentedToken(req, trustedProxyToken)) {
      const viewer = req.header(VIEWER_IP_HEADER)?.trim()
      if (viewer) return viewerBucket(viewer)
    }
    return viewerBucket(req.ip || "unknown")
  }

/** One budget per IPv4 address and per IPv6 /64, the block one subscriber is routed. */
export function viewerBucket(ip: string): string {
  if (!ipaddr.isValid(ip)) return ip
  const address = ipaddr.process(ip)
  if (address.kind() === "ipv4") return address.toString()
  const prefix = (address as ipaddr.IPv6).parts.slice(0, 4)
  return `${prefix.map((part) => part.toString(16)).join(":")}::/64`
}

/** The claimed name, when the body carries one the route would accept. */
const claimedName = (req: Request): string | null => {
  const nameHash: unknown = (req.body as { nameHash?: unknown } | null | undefined)?.nameHash
  return typeof nameHash === "string" && NAME_HASH_HEX.test(nameHash)
    ? nameHash.toLowerCase()
    : null
}

/**
 * The per-name charge. Claiming is one atomic statement that answers "did I create this?", so two
 * concurrent submissions of the same new name cannot both believe they were first and each spend a
 * slot. Whoever loses the claim rides free; whoever wins pays the budget.
 *
 * A claim is given back when the limiter refuses, so a name it turned away is never recorded as
 * paid — otherwise a refusal could be replayed straight past the budget.
 */
function perNameCharge(
  store: PgRateLimitStore,
  windowMs: number,
  byViewer: (req: Request) => string,
) {
  const key = (req: Request, name: string) => `${byViewer(req)}|${name}`

  const rideFree = async (req: Request): Promise<boolean> => {
    const name = claimedName(req)
    if (!name) return false
    // An unreadable store charges the request: a rejecting `skip` would 500 it instead, and the
    // budget's own store is failing too, so `passOnStoreError` still lets it through.
    const won = await store.claim(NAME_CHARGES, key(req, name), windowMs).catch(() => true)
    return !won
  }

  const release = async (req: Request): Promise<void> => {
    const name = claimedName(req)
    if (name) await store.release(NAME_CHARGES, key(req, name)).catch(() => {})
  }

  return { rideFree, release }
}

/** The limiter answers its own refusal and never calls `next`; a refused request gives its claim
 * back so the name it named is still unpaid. */
const releaseOnRefuse =
  (limiter: RequestHandler, release: (req: Request) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    let admitted = false
    res.on("finish", () => {
      if (!admitted) void release(req)
    })
    limiter(req, res, (err?: unknown) => {
      admitted = true
      next(err)
    })
  }

/** Runs `first`, then `second` only if the first admitted. */
const both =
  (first: RequestHandler, second: RequestHandler): RequestHandler =>
  (req, res, next) =>
    first(req, res, (err?: unknown) => (err ? next(err) : second(req, res, next)))

/** The limiter handlers, built once so no call site can mint a second budget by accident. */
export interface AccountServiceLimiters {
  onboardingGated: RequestHandler
  /** The request ceiling alone, the same limiter `onboardingGated` runs first: for gated requests
   * that name no name, so they share the ceiling without spending the name budget. */
  onboardingRequests: RequestHandler
  /** `GET /domain/available`, unauthenticated: its own per-viewer budget, never the onboarding one. */
  availability: RequestHandler
  /** `POST /domain/draw`, unauthenticated: its own per-viewer budget. */
  draw: RequestHandler
  inviteCode: RequestHandler
  inviteAttribute: RequestHandler
  inviteStatus: RequestHandler
  /** `POST /domain/eligibility/claim`: its own per-viewer budget. */
  pastUser: RequestHandler
  potKeyPublish: RequestHandler
  potKeyLookup: RequestHandler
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
  trustedProxyToken = "",
): AccountServiceLimiters {
  if (disabled || !store) {
    return {
      onboardingGated: passThrough,
      onboardingRequests: passThrough,
      availability: passThrough,
      draw: passThrough,
      inviteCode: passThrough,
      inviteAttribute: passThrough,
      inviteStatus: passThrough,
      pastUser: passThrough,
      potKeyPublish: passThrough,
      potKeyLookup: passThrough,
    }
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

  const byViewer = viewerKey(trustedProxyToken)
  const charge = perNameCharge(store, ONBOARDING_WINDOW_MS, byViewer)

  const invite = (route: string, max: number) =>
    build(`invite-${route}`, ONBOARDING_WINDOW_MS, max, "Too many invite requests", byViewer)

  const requests = build(
    "onboarding-requests",
    ONBOARDING_WINDOW_MS,
    ONBOARDING_REQUEST_MAX,
    "Too many onboarding requests",
    byViewer,
  )

  return {
    availability: build(
      "availability",
      60_000,
      AVAILABILITY_MAX,
      "Too many availability checks",
      byViewer,
    ),
    draw: both(
      build("draw", ONBOARDING_WINDOW_MS, DRAW_MAX, "Too many draws", byViewer),
      rateLimit({
        windowMs: 60_000,
        max: DRAW_REPLICA_MAX,
        standardHeaders: true,
        legacyHeaders: false,
        store: new MemoryStore(),
        keyGenerator: () => "replica",
        message: { error: "Too many draws" },
      }),
    ),
    inviteCode: invite("code", INVITE_CODE_MAX),
    inviteAttribute: invite("attribute", INVITE_ATTRIBUTE_MAX),
    inviteStatus: invite("status", INVITE_STATUS_MAX),
    pastUser: build(
      "past-user",
      ONBOARDING_WINDOW_MS,
      PAST_USER_MAX,
      "Too many past-user claims",
      byViewer,
    ),
    potKeyPublish: build(
      "pot-key-publish",
      ONBOARDING_WINDOW_MS,
      POT_KEY_PUBLISH_MAX,
      "Too many pot-key publishes",
      byViewer,
    ),
    potKeyLookup: build(
      "pot-key-lookup",
      60_000,
      POT_KEY_LOOKUP_MAX,
      "Too many pot-key lookups",
      byViewer,
    ),
    onboardingRequests: requests,
    onboardingGated: both(
      requests,
      releaseOnRefuse(
        build(
          "onboarding-gated",
          ONBOARDING_WINDOW_MS,
          ONBOARDING_GATED_MAX,
          "Too many names attempted",
          byViewer,
          charge.rideFree,
        ),
        charge.release,
      ),
    ),
  }
}

/** Pass-through limiters for tests that are not exercising rate limiting. */
export function disabledLimiters(): AccountServiceLimiters {
  return createLimiters(null, true)
}
