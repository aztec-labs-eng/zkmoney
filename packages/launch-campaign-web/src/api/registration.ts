/**
 * Proxies the campaign's name-reservation call to the claim server (`packages/backend/account-service`
 * `/domain/sign`, registration-fee.md). A server-side hop rather than a direct browser call for two
 * reasons: account-service listens on port 5060, which every browser refuses outright
 * (net::ERR_UNSAFE_PORT — it's the SIP port), and its URL stays a server-only config value like
 * every other external dependency this app has (X, in the removed OAuth flow; xAI; web-push).
 *
 * This is a thin, unauthenticated-by-us pass-through: the request is already signed by the caller's
 * own bootstrap key (`src/registration/accountServiceClient.ts`), and account-service's own gate and
 * rate limiter are the actual authority — this route only relays the body, the signature header, and
 * whatever status/body/Retry-After the service answers with.
 *
 * Both forwards name the end user to account-service, which keys its `/domain/sign` rate limiter on
 * the viewer address: a server-to-server hop otherwise presents this Lambda's egress address and
 * collapses every campaign user into one budget. See `viewerHeaders`.
 *
 * The forward uses Node's `http`/`https` directly, NOT `fetch`: undici enforces the same WHATWG
 * "bad ports" list the browser does, so `fetch` to :5060 throws `bad port` before it ever connects.
 */

import { request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  PROXY_TOKEN_HEADER,
  VIEWER_IP_HEADER,
} from "@obsidion/core/constants"
import { namehash } from "viem"
import { isBareTag } from "../tagShape"

export { BOOTSTRAP_SIGNATURE_HEADER, PROXY_TOKEN_HEADER, VIEWER_IP_HEADER }

const HEX32 = /^0x[0-9a-fA-F]{64}$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const ACCOUNT_SERVICE_USER_AGENT = "obsidion-launch-campaign"

/** Default bound on the entitlement push, which runs inside another user's request. */
export const ENTITLEMENT_PUSH_TIMEOUT_MS = 5_000

/**
 * Retry policy for both account-service hops, mirroring account-service's own `retryingFetch`:
 * three attempts, 250ms doubling. Two deliberate narrowings:
 *
 * 429 is never retried. The `/domain/sign` budget is a few names per ten minutes, and an immediate
 * retry cannot find room the refusal just proved is gone; the status and its Retry-After are
 * relayed so the browser backs off with the real number.
 *
 * `/domain/sign` retries only when NO response arrived. Each call the service processes bumps a
 * capped `attempts` counter on the claim row, so replaying one it already handled burns the
 * caller's claim attempts. `/domain/available` reads nothing and retries a 5xx too.
 */
const MAX_ATTEMPTS = 3
const BASE_DELAY_MS = 250

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Runs `attempt` with exponential backoff. A rejection is always a transport failure (no response
 * arrived); `retryResponse` decides whether a response that DID arrive is worth another go. */
async function withBackoff<T>(
  attempt: () => Promise<T>,
  retryResponse: (result: T) => boolean,
): Promise<T> {
  let lastError: unknown
  for (let n = 0; n < MAX_ATTEMPTS; n++) {
    if (n > 0) await sleep(BASE_DELAY_MS * 2 ** (n - 1))
    try {
      const result = await attempt()
      if (n === MAX_ATTEMPTS - 1 || !retryResponse(result)) return result
    } catch (err) {
      lastError = err
    }
  }
  throw lastError ?? new Error("account-service did not answer")
}

export interface ReserveNameDeps {
  accountServiceUrl: string
  /**
   * Shared secret that lets these calls name the viewer they are made for. Without it
   * account-service budgets every campaign visitor against this app's egress address, because
   * that address is the socket peer it sees. Empty just falls back to that.
   */
  trustedProxyToken: string
}

/**
 * Names the viewer to account-service's limiter. `x-forwarded-for` cannot do this job: CloudFront
 * and the ALB append to whatever we write, so account-service's `trust proxy` hop count resolves
 * our own egress rather than the address we meant.
 */
function viewerHeaders(token: string, viewer: string | null): Record<string, string> {
  if (!token || !viewer) return {}
  return { [PROXY_TOKEN_HEADER]: token, [VIEWER_IP_HEADER]: viewer }
}

export interface ReserveNameRequest {
  keyId: string
  nameHash: string
  userAddress: string
  /** The bare tag `nameHash` commits to; bound to the caller's campaign user on a 200. */
  handle: string
  /** Wire domain the handle hashes against; mirrors the client's `VITE_ENS_DOMAIN`. */
  ensDomain: string
  signature: string | undefined
  /** The end user's address, relayed so account-service's limiter budgets per viewer. */
  viewerAddress: string | null
}

export interface ReserveNameResult {
  status: number
  body: unknown
  retryAfterSec: number | undefined
}

function badRequest(message: string): ReserveNameResult {
  return { status: 400, body: { error: message }, retryAfterSec: undefined }
}

/** POST JSON over Node http/https (see the module comment on why not `fetch`), relaying the raw
 * status, parsed body, and numeric Retry-After. Rejects on a transport error, on an answer cut off
 * before its body completed, or once `timeoutMs` passes without a complete answer. */
function postJson(
  url: string,
  headers: Record<string, string>,
  payload: string,
  timeoutMs?: number,
): Promise<ReserveNameResult> {
  const u = new URL(url)
  const request = u.protocol === "https:" ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
    let settled = false
    const settle = (outcome: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      outcome()
    }
    const fail = (err: Error) => {
      settle(() => reject(err))
      r.destroy(err)
    }
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(
            () => fail(new Error(`account-service gave no answer within ${timeoutMs}ms`)),
            timeoutMs,
          )
    const r = request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method: "POST",
        headers: {
          ...headers,
          "user-agent": ACCOUNT_SERVICE_USER_AGENT,
          "content-length": Buffer.byteLength(payload),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on("data", (c) => chunks.push(c as Buffer))
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8")
          let body: unknown = {}
          try {
            body = text ? JSON.parse(text) : {}
          } catch {
            body = {}
          }
          const retryAfterRaw = res.headers["retry-after"]
          const retryAfterSec =
            typeof retryAfterRaw === "string" && /^\d+$/.test(retryAfterRaw)
              ? Number(retryAfterRaw)
              : undefined
          settle(() => resolve({ status: res.statusCode ?? 502, body, retryAfterSec }))
        })
        res.on("error", fail)
        // After "end" this is a no-op; before it, the answer was cut off.
        res.on("close", () =>
          fail(new Error("account-service closed the connection before the answer completed")),
        )
      },
    )
    r.on("error", fail)
    r.end(payload)
  })
}

/** Validates the request shape ourselves (never trust the account-service to reject it the same
 * way we'd want a 400 phrased), then forwards to `/domain/sign` and relays its answer verbatim.
 * The handle must be the bare tag `nameHash` commits to: the claim server only ever sees the
 * node, so this is the one place the name a user is bound to is checked against what it reserved. */
export async function proxyReserveName(
  deps: ReserveNameDeps,
  req: ReserveNameRequest,
): Promise<ReserveNameResult> {
  const signature = req.signature
  if (!signature) return badRequest(`missing ${BOOTSTRAP_SIGNATURE_HEADER} header`)
  if (typeof req.keyId !== "string" || req.keyId.length === 0 || req.keyId.length > 64) {
    return badRequest("keyId is required")
  }
  if (!HEX32.test(req.nameHash)) return badRequest("nameHash must be a 0x 32-byte hex string")
  if (!ADDRESS.test(req.userAddress)) return badRequest("userAddress must be a 0x 20-byte address")
  if (typeof req.handle !== "string" || !isBareTag(req.handle)) {
    return badRequest("handle must be a bare tag, 3-30 chars")
  }
  if (!req.ensDomain) return badRequest("ensDomain is not configured")
  if (namehash(`${req.handle}.${req.ensDomain}`) !== req.nameHash.toLowerCase()) {
    return badRequest("nameHash does not commit to handle")
  }

  try {
    return await withBackoff(
      () =>
        postJson(
          `${deps.accountServiceUrl.replace(/\/$/, "")}/domain/sign`,
          {
            "content-type": "application/json",
            [BOOTSTRAP_SIGNATURE_HEADER]: signature,
            ...viewerHeaders(deps.trustedProxyToken, req.viewerAddress),
          },
          JSON.stringify({
            keyId: req.keyId,
            nameHash: req.nameHash,
            userAddress: req.userAddress,
          }),
        ),
      () => false,
    )
  } catch (err) {
    // Unreachable claim server: a typed 503 (not a bare 500) so the client's retry classifier
    // treats it as wait-and-retry, same as an account-service 503.
    console.error("[registration] account-service unreachable:", err)
    return { status: 503, body: { error: "claim server unavailable" }, retryAfterSec: 15 }
  }
}

export interface ReservationLookupRequest {
  keyId: string
  /** Unix seconds the caller signed; account-service refuses one far from its own clock. */
  timestamp: number
  signature: string | undefined
  /** The end user's address, relayed so account-service's limiter budgets per viewer. */
  viewerAddress: string | null
}

export interface ReservationLookupResult {
  status: number
  body: unknown
  retryAfterSec: number | undefined
}

/**
 * The names the claim server holds for `keyId` (`POST /domain/reservation`), signed by the key
 * itself over the timestamped preimage. Read-only on the far side, so a 5xx is retried; the
 * answer is relayed verbatim and a 2xx body carries `nameHashes`.
 */
export async function proxyReservationLookup(
  deps: ReserveNameDeps,
  req: ReservationLookupRequest,
): Promise<ReservationLookupResult> {
  const signature = req.signature
  if (!signature) return badRequest(`missing ${BOOTSTRAP_SIGNATURE_HEADER} header`)
  if (typeof req.keyId !== "string" || req.keyId.length === 0 || req.keyId.length > 64) {
    return badRequest("keyId is required")
  }
  if (!Number.isInteger(req.timestamp)) return badRequest("timestamp must be unix seconds")
  try {
    return await withBackoff(
      () =>
        postJson(
          `${deps.accountServiceUrl.replace(/\/$/, "")}/domain/reservation`,
          {
            "content-type": "application/json",
            [BOOTSTRAP_SIGNATURE_HEADER]: signature,
            ...viewerHeaders(deps.trustedProxyToken, req.viewerAddress),
          },
          JSON.stringify({ keyId: req.keyId, timestamp: req.timestamp }),
        ),
      (r) => r.status >= 500,
    )
  } catch (err) {
    console.error("[registration] account-service unreachable:", err)
    return { status: 503, body: { error: "claim server unavailable" }, retryAfterSec: 15 }
  }
}

export interface CheckAvailabilityRequest {
  handle: string
  /** Wire domain the handle hashes against; mirrors the client's `VITE_ENS_DOMAIN`. */
  ensDomain: string
  /** The end user's address, relayed so account-service's limiter budgets per viewer. */
  viewerAddress: string | null
}

export interface CheckAvailabilityResult {
  status: number
  body: unknown
}

/** GET JSON over Node http/https (same reason as `postJson`: undici's fetch refuses :5060/:8060 as
 * unsafe ports), relaying the raw status and parsed body. Rejects on a transport error. */
function getJson(
  url: string,
  headers: Record<string, string> = {},
): Promise<CheckAvailabilityResult> {
  const u = new URL(url)
  const request = u.protocol === "https:" ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
    const r = request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method: "GET",
        headers: { ...headers, "user-agent": ACCOUNT_SERVICE_USER_AGENT },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on("data", (c) => chunks.push(c as Buffer))
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8")
          let body: unknown = {}
          try {
            body = text ? JSON.parse(text) : {}
          } catch {
            body = {}
          }
          resolve({ status: res.statusCode ?? 502, body })
        })
      },
    )
    r.on("error", reject)
    r.end()
  })
}

/** The proxy's own answer when the claim server has no `/domain/available` (it 404s): a 200 so the
 * browser console stays clean on every name pick, and a status the client already maps to
 * "don't block the pick". */
const AVAILABILITY_UNKNOWN: CheckAvailabilityResult = { status: 200, body: { status: "unknown" } }

/**
 * Proactive name-availability check (registration-fee.md Campaign): hashes the bare tag to its wire
 * nameHash and forwards to account-service's unauthenticated `GET /domain/available?nameHash=…`,
 * relaying its `{ status: "available" | "reserved" | "blocked" }` verbatim. Unlike the reserve proxy
 * this signs nothing — it only reads a name's global policy state before the passkey ceremony. A
 * missing endpoint (404, until the claim server ships it) answers `{ status: "unknown" }`; an
 * unreachable one is relayed as a 503. The client treats both as "don't block the name pick", since
 * reserve stays the authority.
 */
export async function proxyCheckAvailability(
  deps: ReserveNameDeps,
  req: CheckAvailabilityRequest,
): Promise<CheckAvailabilityResult> {
  if (typeof req.handle !== "string" || !isBareTag(req.handle)) {
    return { status: 400, body: { error: "handle must be a bare tag, 3-30 chars" } }
  }
  if (!req.ensDomain) return { status: 400, body: { error: "ensDomain is not configured" } }
  const nameHash = namehash(`${req.handle}.${req.ensDomain}`)
  try {
    const result = await withBackoff(
      () =>
        getJson(
          `${deps.accountServiceUrl.replace(/\/$/, "")}/domain/available?nameHash=${nameHash}`,
          viewerHeaders(deps.trustedProxyToken, req.viewerAddress),
        ),
      (r) => r.status >= 500,
    )
    return result.status === 404 ? AVAILABILITY_UNKNOWN : result
  } catch (err) {
    console.error("[registration] account-service unreachable:", err)
    return { status: 503, body: { error: "claim server unavailable" } }
  }
}

export interface PredictAccountRequest {
  bootstrap: string
}

export interface PredictAccountResult {
  status: number
  body: unknown
}

const ACCOUNT_UNAVAILABLE: PredictAccountResult = {
  status: 503,
  body: { error: "claim server cannot predict the account for this reservation" },
}

export async function proxyPredictAccount(
  deps: Pick<ReserveNameDeps, "accountServiceUrl">,
  req: PredictAccountRequest,
): Promise<PredictAccountResult> {
  if (!ADDRESS.test(req.bootstrap)) {
    return { status: 400, body: { error: "bootstrap must be a 0x 20-byte address" } }
  }
  try {
    const result = await getJson(
      `${deps.accountServiceUrl.replace(/\/$/, "")}/domain/account?bootstrap=${req.bootstrap}`,
    )
    return result.status === 404 ? ACCOUNT_UNAVAILABLE : result
  } catch (err) {
    console.error("[registration] account-service unreachable:", err)
    return { status: 503, body: { error: "claim server unavailable" } }
  }
}

export interface GrantEntitlementRequest {
  subject: string
  camp: string
  /** Shared bearer token; both services must carry the same value. Empty skips the call, which is
   * what an environment with no token configured wants — account-service does not mount the route
   * there either. */
  token: string
  /** How long the push may hold the request it runs inside; a silent far side counts as a failure
   * once it passes. */
  timeoutMs: number
}

/**
 * Tells account-service that `subject` earned their tag, so it quotes the reduced schedule when
 * they register (`POST /domain/entitlements`). Server-to-server: the caller is this service, not a
 * user, so it presents a shared bearer token rather than a bootstrap-key signature.
 *
 * Best-effort by design. The write is idempotent on the far side, and every path that can grant one
 * runs again on the user's next action, so a failure here costs a retry rather than the tag. It is
 * never allowed to fail the request that triggered it.
 */
export async function grantEntitlement(
  deps: Pick<ReserveNameDeps, "accountServiceUrl">,
  req: GrantEntitlementRequest,
): Promise<boolean> {
  if (!req.token) return false
  try {
    const result = await postJson(
      `${deps.accountServiceUrl.replace(/\/$/, "")}/domain/entitlements`,
      { "content-type": "application/json", authorization: `Bearer ${req.token}` },
      JSON.stringify({ subject: req.subject, camp: req.camp }),
      req.timeoutMs,
    )
    if (result.status >= 400) {
      console.error("[entitlements] account-service refused the grant:", result.status, result.body)
      return false
    }
    return true
  } catch (err) {
    console.error("[entitlements] account-service unreachable:", err)
    return false
  }
}
