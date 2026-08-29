/**
 * The hand-off to the wallet (packages/web-wallet): the campaign owns picking and reserving a name
 * (registration-fee.md Campaign); the wallet owns the deposit + register step, since only it can
 * derive the SIPA (it needs the wallet's own keys, not this app's reservation credential — see
 * `campaignAccount.ts`). Handing off is therefore just a deep link carrying the reserved name to the
 * wallet's signup wizard (`/claim/:handle`, `OnboardingScreen`). `entry=passkey` tells the wizard
 * the user already holds the shared passkey, so it leads with entering (the same passkey re-derives
 * the same account there) rather than creating; the wallet then makes its own `/domain/sign` call —
 * the campaign response contains no NameClaim and the hold lasts through
 * `ACCOUNT_RESERVATION_HOLD_SECONDS`.
 */

import { passkeyHandoffHint } from "./campaignAccount"

const DEFAULT_WALLET_URL = "http://localhost:5173"
const RESERVATION_KEY = "lcw.reservation"

function walletBaseUrl(): string {
  return (import.meta.env.VITE_WALLET_URL || DEFAULT_WALLET_URL).replace(/\/$/, "")
}

/** The last successful reservation, containing only handoff hints. */
export interface ReservationHint {
  handle: string
  /** Reservation deadline, unix seconds. */
  deadline?: string
  /** When the name was reserved, unix ms. */
  reservedAt?: number
}

export const FREE_TAG_WINDOW_DAYS = 3

/** Public material of the passkey the campaign created, letting the wallet assert that one
 * credential and pick the right recovered key instead of running a second assertion. */
export interface PasskeyHint {
  /** base64url credential id */
  credentialId: string
  /** raw 64-byte x||y public key, hex, no 0x; absent when only an assertion was seen */
  pubkeyHex?: string
}

export function rememberReservation(hint: ReservationHint): void {
  try {
    localStorage.setItem(RESERVATION_KEY, JSON.stringify(hint))
  } catch {
    // Best-effort: without it the wallet just asks for the terms itself.
  }
}

function storedReservation(handle: string): ReservationHint | null {
  try {
    const raw = localStorage.getItem(RESERVATION_KEY)
    const hint = raw ? (JSON.parse(raw) as ReservationHint) : null
    return hint?.handle === handle ? hint : null
  } catch {
    return null
  }
}

/**
 * `/claim/<handle>?entry=passkey[&until=…&cred=…&pk=…]` on the wallet's origin.
 * `entry` says the passkey exists; the rest are the hints above, each omitted when unknown.
 */
export function buildWalletHandoffUrl(
  base: string,
  handle: string,
  reservation: ReservationHint | null,
  passkey: PasskeyHint | null,
): string {
  const params = new URLSearchParams({ entry: "passkey" })
  if (reservation?.deadline) params.set("until", reservation.deadline)
  if (passkey) {
    params.set("cred", passkey.credentialId)
    if (passkey.pubkeyHex) params.set("pk", passkey.pubkeyHex)
  }
  return `${base}/claim/${encodeURIComponent(handle)}?${params}`
}

export function walletHandoffUrl(handle: string): string {
  return buildWalletHandoffUrl(
    walletBaseUrl(),
    handle,
    storedReservation(handle),
    passkeyHandoffHint(),
  )
}
