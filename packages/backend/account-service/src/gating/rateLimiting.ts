import { timingSafeEqual } from "crypto"

import rateLimit, { MemoryStore } from "express-rate-limit"
import type { Request, RequestHandler } from "express"
import ipaddr from "ipaddr.js"
import { PROXY_TOKEN_HEADER, VIEWER_IP_HEADER } from "@obsidion/core/constants"

import type { PgRateLimitStore } from "./PgRateLimitStore.js"

const ONBOARDING_WINDOW_MS = 10 * 60 * 1000

export const ONBOARDING_GATED_MAX = 3

export const ONBOARDING_REQUEST_MAX = 100

export const AVAILABILITY_MAX = 60

export const DRAW_MAX = 10

export const DRAW_REPLICA_MAX = 300

export const INVITE_CODE_MAX = 20
export const INVITE_ATTRIBUTE_MAX = 10
export const INVITE_STATUS_MAX = 40
export const PAST_USER_MAX = 10

export const PAST_USER_LINKS_MAX = 60

export const NAME_HASH_HEX = /^0x[0-9a-fA-F]{64}$/

const NAME_CHARGES = "onboarding-name-ip"

export { PROXY_TOKEN_HEADER, VIEWER_IP_HEADER }

function presentedToken(req: Request, expected: string): boolean {
  const presented = req.header(PROXY_TOKEN_HEADER) ?? ""
  if (!expected || presented.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(presented), Buffer.from(expected))
}

export const viewerKey =
  (trustedProxyToken: string, groupIpv6 = true) =>
  (req: Request): string => {
    if (trustedProxyToken && presentedToken(req, trustedProxyToken)) {
      const viewer = req.header(VIEWER_IP_HEADER)?.trim()
      if (viewer) return viewerBucket(viewer, groupIpv6)
    }
    return viewerBucket(req.ip || "unknown", groupIpv6)
  }

export function viewerBucket(ip: string, groupIpv6 = true): string {
  if (!ipaddr.isValid(ip)) return ip
  const address = ipaddr.process(ip)
  if (!groupIpv6 || address.kind() === "ipv4") return address.toString()
  const prefix = (address as ipaddr.IPv6).parts.slice(0, 4)
  return `${prefix.map((part) => part.toString(16)).join(":")}::/64`
}

const claimedName = (req: Request): string | null => {
  const nameHash: unknown = (req.body as { nameHash?: unknown } | null | undefined)?.nameHash
  return typeof nameHash === "string" && NAME_HASH_HEX.test(nameHash)
    ? nameHash.toLowerCase()
    : null
}

function perNameCharge(
  store: PgRateLimitStore,
  windowMs: number,
  byViewer: (req: Request) => string,
) {
  const key = (req: Request, name: string) => `${byViewer(req)}|${name}`

  const rideFree = async (req: Request): Promise<boolean> => {
    const name = claimedName(req)
    if (!name) return false
    const won = await store.claim(NAME_CHARGES, key(req, name), windowMs).catch(() => true)
    return !won
  }

  const release = async (req: Request): Promise<void> => {
    const name = claimedName(req)
    if (name) await store.release(NAME_CHARGES, key(req, name)).catch(() => {})
  }

  return { rideFree, release }
}

const both =
  (first: RequestHandler, second: RequestHandler): RequestHandler =>
  (req, res, next) =>
    first(req, res, (err?: unknown) => (err ? next(err) : second(req, res, next)))

export interface AccountServiceLimiters {
  onboardingGated: RequestHandler
  onboardingRequests: RequestHandler
  availability: RequestHandler
  draw: RequestHandler
  inviteCode: RequestHandler
  inviteAttribute: RequestHandler
  inviteStatus: RequestHandler
  pastUser: RequestHandler
  pastUserLinks: RequestHandler
}

const passThrough: RequestHandler = (_req, _res, next) => next()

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
      pastUserLinks: passThrough,
    }
  }

  const build = (
    namespace: string,
    windowMs: number,
    max: number,
    message: string,
    key: (req: Request) => string,
    skip?: (req: Request) => Promise<boolean>,
    beforeRefuse?: (req: Request) => Promise<void>,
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
      ...(beforeRefuse
        ? {
            handler: async (req, res, _next, options) => {
              await beforeRefuse(req)
              res.status(options.statusCode).send(options.message)
            },
          }
        : {}),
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
    pastUserLinks: build(
      "past-user-links",
      60_000,
      PAST_USER_LINKS_MAX,
      "Too many past-user link counts",
      byViewer,
    ),
    onboardingRequests: requests,
    onboardingGated: both(
      requests,
      build(
        "onboarding-gated",
        ONBOARDING_WINDOW_MS,
        ONBOARDING_GATED_MAX,
        "Too many names attempted",
        byViewer,
        charge.rideFree,
        charge.release,
      ),
    ),
  }
}

export function disabledLimiters(): AccountServiceLimiters {
  return createLimiters(null, true)
}
