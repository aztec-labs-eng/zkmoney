/**
 * Minimal client for the claim server's `/domain/sign` (`packages/backend/account-service`,
 * registration-fee.md): reserves a name and returns its signed NameClaim (plus an optional campaign
 * fee waiver), or a typed refusal when the name is blocked or already held. Mirrors
 * `@obsidion/front-core`'s `AccountServiceClient.signDomain`/`isNameReserved`/`isNameBlocked`
 * (registration-fee.md, PR #1174) without the rest of that client's a1/paymaster/bundler surface,
 * which this app never calls.
 *
 * The request goes through this app's own `/api/registration/reserve` (never straight to
 * account-service): the service listens on port 5060, which every browser blocks outright
 * (net::ERR_UNSAFE_PORT, the SIP port), so a server-side proxy is required either way — ours also
 * keeps the account-service URL a server-only config value, consistent with every other external
 * call this app makes.
 */

import { BOOTSTRAP_SIGNATURE_HEADER } from "@obsidion/core/constants"
import { type Address, type Hex, isAddress, toHex } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"
import { sitePath } from "../../lib/sitePath"

export { BOOTSTRAP_SIGNATURE_HEADER }

export interface FeeWaiverResponse {
  signature: Hex
  nonce: string
  deadline: string
}

/**
 * The operator-signed `SignedTerms` struct `RegistrationController.register()` verifies. It DEFINES
 * this name's registration fee and minimum deposit, so it is the only authority on whether the tag
 * is earned (`reduced`). Passed through untouched; uint256s are decimal strings, since JSON has
 * no bigint. Absent when the deployment configures no controller, leaving the contract's own
 * immutable schedule to apply.
 */
export interface SignedTermsResponse {
  fee: string
  minDeposit: string
  nonce: string
  deadline: string
  signature: Hex
  /** The reduced (earned) schedule: the tag price is waived and `fee` is the relayer's sweep fee. */
  reduced?: boolean
}

export interface NameClaimResponse {
  signature: Hex
  nonce: string
  deadline: string
  /** Present when this name is fee-free under the campaign waiver policy (registration-fee.md). */
  waiver?: FeeWaiverResponse
  terms?: SignedTermsResponse
  /** The reservation hold: the name frees for anyone past `deadline` (unix seconds). Absent from
   * a claim server that predates it. */
  hold?: { deadline: string }
}

/** Byte-identical to the backend's `DOMAIN_SIGN_PREIMAGE` / front-core's copy. */
export const DOMAIN_SIGN_PREIMAGE = (nameHash: string, userAddress: string): string =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:${nameHash.toLowerCase()}:${userAddress.toLowerCase()}`

/** Byte-identical to the backend's `DOMAIN_RESERVATION_PREIMAGE`. */
export const DOMAIN_RESERVATION_PREIMAGE = (keyId: string, timestamp: number): string =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_RESERVATION:${keyId.toLowerCase()}:${timestamp}`

export class AccountServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
    readonly retryAfterSec?: number,
  ) {
    super(message)
    this.name = "AccountServiceError"
  }
}

/** account-service spreads `HttpError.details` into the body, so `reason` sits beside `error`. */
function reasonOf(err: unknown): string | undefined {
  return err instanceof AccountServiceError
    ? (err.body as { reason?: string } | undefined)?.reason
    : undefined
}

/** The name-policy 409: reserved by another user (registration-fee.md Campaign). */
export function isNameReserved(err: unknown): boolean {
  return (
    err instanceof AccountServiceError && err.status === 409 && reasonOf(err) === "name_reserved"
  )
}

/** The name-policy 403: blocklisted and can never be claimed. */
export function isNameBlocked(err: unknown): boolean {
  return (
    err instanceof AccountServiceError && err.status === 403 && reasonOf(err) === "name_blocked"
  )
}

/** A wait-and-retry 409 on OUR OWN in-flight reservation — never "the name is taken". */
export function isTransientConflict(err: unknown): boolean {
  const reason = reasonOf(err)
  return (
    err instanceof AccountServiceError &&
    err.status === 409 &&
    (reason === "claim_inflight" || reason === "claim_conflict" || reason === "claim_superseded")
  )
}

export function isRateLimited(err: unknown): boolean {
  return err instanceof AccountServiceError && (err.status === 429 || err.status === 503)
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.buffer as ArrayBuffer)
  return new Uint8Array(digest)
}

/**
 * Reserve `nameHash` for `bootstrap.address`, signing the request preimage with a RAW secp256k1
 * signature over its sha256 digest (no EIP-191/712 prefix) — the same shape the wallet's
 * `BootstrapKeyProvider` produces. `keyId` is the signer's own address, lowercased, matching what
 * the gate recovers. `handle` is the bare tag `nameHash` commits to: the proxy checks the two agree
 * and binds it to the signed-in user on a 200.
 */
export async function reserveName(
  bootstrap: Pick<PrivateKeyAccount, "address" | "sign">,
  nameHash: Hex,
  userAddress: Address,
  handle: string,
): Promise<NameClaimResponse> {
  const preimage = DOMAIN_SIGN_PREIMAGE(nameHash, userAddress)
  const clientDataHash = await sha256(new TextEncoder().encode(preimage))
  const signature = await bootstrap.sign({ hash: toHex(clientDataHash) })
  const keyId = bootstrap.address.toLowerCase()

  const res = await fetch(sitePath("/api/registration/reserve"), {
    method: "POST",
    headers: { "content-type": "application/json", [BOOTSTRAP_SIGNATURE_HEADER]: signature },
    body: JSON.stringify({ keyId, nameHash, userAddress, handle }),
  })
  const body = await res.json().catch(() => ({} as Record<string, unknown>))
  if (!res.ok) throw refusalFrom(res, body)
  return body as NameClaimResponse
}

/**
 * Asks the campaign to record a reservation the claim server holds for `bootstrap` but the campaign
 * never wrote (`/api/registration/reservation`), signing account-service's timestamped lookup
 * preimage the way `reserveName` signs its claim. True once the handle is bound; false when the
 * claim server holds no such name for this key.
 */
export async function recoverReservation(
  bootstrap: Pick<PrivateKeyAccount, "address" | "sign">,
  handle: string,
): Promise<boolean> {
  const keyId = bootstrap.address.toLowerCase()
  const timestamp = Math.floor(Date.now() / 1000)
  const preimage = DOMAIN_RESERVATION_PREIMAGE(keyId, timestamp)
  const clientDataHash = await sha256(new TextEncoder().encode(preimage))
  const signature = await bootstrap.sign({ hash: toHex(clientDataHash) })

  const res = await fetch(sitePath("/api/registration/reservation"), {
    method: "POST",
    headers: { "content-type": "application/json", [BOOTSTRAP_SIGNATURE_HEADER]: signature },
    body: JSON.stringify({ keyId, timestamp, handle }),
  })
  if (res.ok) return true
  const body = await res.json().catch(() => ({} as Record<string, unknown>))
  if (res.status === 404 || res.status === 409) return false
  throw refusalFrom(res, body)
}

function refusalFrom(res: Response, body: Record<string, unknown>): AccountServiceError {
  const message = typeof body?.error === "string" ? body.error : res.statusText
  const retryAfterRaw = res.headers.get("Retry-After")
  const retryAfterSec =
    retryAfterRaw !== null && /^\d+$/.test(retryAfterRaw) ? Number(retryAfterRaw) : undefined
  return new AccountServiceError(res.status, message, body, retryAfterSec)
}

export async function fetchReservationOwner(bootstrap: Address): Promise<Address> {
  const res = await fetch(sitePath(`/api/registration/account?bootstrap=${bootstrap}`), {
    headers: { accept: "application/json" },
  })
  const body = await res.json().catch(() => ({} as Record<string, unknown>))
  if (!res.ok) throw refusalFrom(res, body)
  const account: unknown = body?.account
  if (typeof account !== "string" || !isAddress(account)) {
    throw new AccountServiceError(
      502,
      "claim server returned no account for this reservation",
      body,
    )
  }
  return account
}

export type NameAvailability = "available" | "reserved" | "blocked" | "unknown"

/**
 * Proactive availability of a bare tag via `/api/registration/available` (which proxies to
 * account-service `GET /domain/available`). Best-effort and NON-blocking: any non-200, a missing
 * or "unknown" `status` (the proxy's answer while the claim server's endpoint is unshipped), or a
 * network error resolves to "unknown", so a caller never blocks the name pick on it — the reserve
 * call stays the source of truth. Never throws.
 */
export async function checkNameAvailability(handle: string): Promise<NameAvailability> {
  try {
    const res = await fetch(
      sitePath(`/api/registration/available?handle=${encodeURIComponent(handle)}`),
      {
        headers: { accept: "application/json" },
      },
    )
    if (!res.ok) return "unknown"
    const body = (await res.json().catch(() => ({}))) as { status?: unknown }
    return body.status === "available" || body.status === "reserved" || body.status === "blocked"
      ? body.status
      : "unknown"
  } catch {
    return "unknown"
  }
}
