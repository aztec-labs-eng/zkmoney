/**
 * Minimal client for the claim server's `/domain/reserve` (`packages/backend/account-service`,
 * registration-fee.md): reserves a name without returning a NameClaim, or returns a typed refusal
 * when the name is blocked or already held.
 *
 * The request goes through this app's own `/api/registration/reserve` (never straight to
 * account-service): the service listens on port 5060, which every browser blocks outright
 * (net::ERR_UNSAFE_PORT, the SIP port), so a server-side proxy is required either way — ours also
 * keeps the account-service URL a server-only config value, consistent with every other external
 * call this app makes.
 */

import { type Hex, toHex } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"

/**
 * The operator-signed `SignedTerms` struct `RegistrationController.register()` verifies. It DEFINES
 * this name's registration fee and minimum deposit, so it is the only authority on whether the tag
 * is free (`fee === "0"`). Passed through untouched; uint256s are decimal strings, since JSON has
 * no bigint. Absent when the deployment configures no controller, leaving the contract's own
 * immutable schedule to apply.
 */
export interface SignedTermsResponse {
  fee: string
  minDeposit: string
  nonce: string
  deadline: string
  signature: Hex
}

export interface NameReservationResponse {
  deadline: string
}

export const DOMAIN_RESERVE_PREIMAGE = (nameHash: string): string =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_RESERVE:${nameHash.toLowerCase()}`

/** Byte-identical to the backend's `BOOTSTRAP_SIGNATURE_HEADER`. */
export const BOOTSTRAP_SIGNATURE_HEADER = "x-obsidion-bootstrap-signature"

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
 * Reserve `nameHash` for `bootstrap.address`, signing a RAW secp256k1 request digest.
 * `keyId` is the recovered signer and the reservation owner.
 */
export async function reserveName(
  bootstrap: Pick<PrivateKeyAccount, "address" | "sign">,
  nameHash: Hex,
): Promise<NameReservationResponse> {
  const preimage = DOMAIN_RESERVE_PREIMAGE(nameHash)
  const clientDataHash = await sha256(new TextEncoder().encode(preimage))
  const signature = await bootstrap.sign({ hash: toHex(clientDataHash) })
  const keyId = bootstrap.address.toLowerCase()

  const res = await fetch("/api/registration/reserve", {
    method: "POST",
    headers: { "content-type": "application/json", [BOOTSTRAP_SIGNATURE_HEADER]: signature },
    body: JSON.stringify({ keyId, nameHash }),
  })
  const body = await res.json().catch(() => ({} as Record<string, unknown>))
  if (!res.ok) {
    const message = typeof body?.error === "string" ? body.error : res.statusText
    const retryAfterRaw = res.headers.get("Retry-After")
    const retryAfterSec =
      retryAfterRaw !== null && /^\d+$/.test(retryAfterRaw) ? Number(retryAfterRaw) : undefined
    throw new AccountServiceError(res.status, message, body, retryAfterSec)
  }
  return body as NameReservationResponse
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
    const res = await fetch(`/api/registration/available?handle=${encodeURIComponent(handle)}`, {
      headers: { accept: "application/json" },
    })
    if (!res.ok) return "unknown"
    const body = (await res.json().catch(() => ({}))) as { status?: unknown }
    return body.status === "available" || body.status === "reserved" || body.status === "blocked"
      ? body.status
      : "unknown"
  } catch {
    return "unknown"
  }
}
