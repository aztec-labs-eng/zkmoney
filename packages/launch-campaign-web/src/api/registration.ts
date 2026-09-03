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
 * The forward uses Node's `http`/`https` directly, NOT `fetch`: undici enforces the same WHATWG
 * "bad ports" list the browser does, so `fetch` to :5060 throws `bad port` before it ever connects.
 */

import { request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"
import { namehash } from "viem"

const HEX32 = /^0x[0-9a-fA-F]{64}$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const ACCOUNT_SERVICE_USER_AGENT = "obsidion-launch-campaign"
/** Bare tag shape, mirroring the client's `HANDLE_RE` (Register.tsx): the label the wire nameHash
 * commits to (registration-fee.md). Kept in sync so the proxy rejects the same inputs the UI does. */
const BARE_TAG = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/
export const BOOTSTRAP_SIGNATURE_HEADER = "x-obsidion-bootstrap-signature"

export interface ReserveNameDeps {
  accountServiceUrl: string
}

export interface ReserveNameRequest {
  keyId: string
  nameHash: string
  userAddress: string
  signature: string | undefined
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
 * status, parsed body, and numeric Retry-After. Rejects on a transport error. */
function postJson(
  url: string,
  headers: Record<string, string>,
  payload: string,
): Promise<ReserveNameResult> {
  const u = new URL(url)
  const request = u.protocol === "https:" ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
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
          resolve({ status: res.statusCode ?? 502, body, retryAfterSec })
        })
      },
    )
    r.on("error", reject)
    r.end(payload)
  })
}

/** Validates the request shape ourselves (never trust the account-service to reject it the same
 * way we'd want a 400 phrased), then forwards to `/domain/sign` and relays its answer verbatim. */
export async function proxyReserveName(
  deps: ReserveNameDeps,
  req: ReserveNameRequest,
): Promise<ReserveNameResult> {
  if (!req.signature) return badRequest(`missing ${BOOTSTRAP_SIGNATURE_HEADER} header`)
  if (typeof req.keyId !== "string" || req.keyId.length === 0 || req.keyId.length > 64) {
    return badRequest("keyId is required")
  }
  if (!HEX32.test(req.nameHash)) return badRequest("nameHash must be a 0x 32-byte hex string")
  if (!ADDRESS.test(req.userAddress)) return badRequest("userAddress must be a 0x 20-byte address")

  try {
    return await postJson(
      `${deps.accountServiceUrl.replace(/\/$/, "")}/domain/sign`,
      {
        "content-type": "application/json",
        [BOOTSTRAP_SIGNATURE_HEADER]: req.signature,
      },
      JSON.stringify({ keyId: req.keyId, nameHash: req.nameHash, userAddress: req.userAddress }),
    )
  } catch (err) {
    // Unreachable claim server: a typed 503 (not a bare 500) so the client's retry classifier
    // treats it as wait-and-retry, same as an account-service 503.
    console.error("[registration] account-service unreachable:", err)
    return { status: 503, body: { error: "claim server unavailable" }, retryAfterSec: 15 }
  }
}

export interface CheckAvailabilityRequest {
  handle: string
  /** Wire domain the handle hashes against; mirrors the client's `VITE_ENS_DOMAIN`. */
  ensDomain: string
}

export interface CheckAvailabilityResult {
  status: number
  body: unknown
}

/** GET JSON over Node http/https (same reason as `postJson`: undici's fetch refuses :5060/:8060 as
 * unsafe ports), relaying the raw status and parsed body. Rejects on a transport error. */
function getJson(url: string): Promise<CheckAvailabilityResult> {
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
        headers: { "user-agent": ACCOUNT_SERVICE_USER_AGENT },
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
  if (typeof req.handle !== "string" || !BARE_TAG.test(req.handle)) {
    return { status: 400, body: { error: "handle must be a bare tag, 3-30 chars" } }
  }
  if (!req.ensDomain) return { status: 400, body: { error: "ensDomain is not configured" } }
  const nameHash = namehash(`${req.handle}.${req.ensDomain}`)
  try {
    const result = await getJson(
      `${deps.accountServiceUrl.replace(/\/$/, "")}/domain/available?nameHash=${nameHash}`,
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
  deps: ReserveNameDeps,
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
