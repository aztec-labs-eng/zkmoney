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
 */

const HEX32 = /^0x[0-9a-fA-F]{64}$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/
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

  let res: Response
  try {
    res = await fetch(`${deps.accountServiceUrl.replace(/\/$/, "")}/domain/sign`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [BOOTSTRAP_SIGNATURE_HEADER]: req.signature,
      },
      body: JSON.stringify({ keyId: req.keyId, nameHash: req.nameHash, userAddress: req.userAddress }),
    })
  } catch (err) {
    // Unreachable claim server: a typed 503 (not a bare 500) so the client's retry classifier
    // treats it as wait-and-retry, same as an account-service 503.
    console.error("[registration] account-service unreachable:", err)
    return { status: 503, body: { error: "claim server unavailable" }, retryAfterSec: 15 }
  }
  const body = await res.json().catch(() => ({}))
  const retryAfterRaw = res.headers.get("Retry-After")
  const retryAfterSec =
    retryAfterRaw !== null && /^\d+$/.test(retryAfterRaw) ? Number(retryAfterRaw) : undefined
  return { status: res.status, body, retryAfterSec }
}
