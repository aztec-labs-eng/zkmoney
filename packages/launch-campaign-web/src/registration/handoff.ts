/**
 * The hand-off to the wallet (packages/web-wallet): the campaign owns picking and reserving a name
 * (registration-fee.md Campaign); the wallet owns the deposit + register step, since only it can
 * derive the SIPA (it needs the wallet's own keys, not this app's reservation credential — see
 * `campaignAccount.ts`). Handing off is therefore just a deep link carrying the reserved name to the
 * wallet's signup wizard (`/claim/:handle`, `OnboardingScreen`). `entry=passkey` tells the wizard
 * the user already holds the shared passkey, so it leads with entering (the same passkey re-derives
 * the same account there) rather than creating; the wallet then makes its own `/domain/sign` call on
 * the same keyId and subject, which replays the campaign's claim while it is in window.
 */

import { RESERVATION_HOLD_DAYS } from "../../lib/registration/constants"
import { passkeyHandoffHint, rpId } from "./campaignAccount"

const DEFAULT_WALLET_URL = "http://localhost:5173"

/** Wire domain a tag is hashed under: `<tag>.<domain>` is the Registry name. */
export function ensDomain(): string {
  return import.meta.env.VITE_ENS_DOMAIN || "oxidestaging.eth"
}
const RESERVATION_KEY = "lcw.reservation"

function walletBaseUrl(): string {
  return (import.meta.env.VITE_WALLET_URL || DEFAULT_WALLET_URL).replace(/\/$/, "")
}

/**
 * The wallet URL's origin, once it has passed the rule for a recipient of key material: https, or
 * http://localhost for a local pair. A plain-http or opaque ("null") origin is refused.
 */
export function walletOriginFrom(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`VITE_WALLET_URL is not a URL: ${url}`)
  }
  const local = parsed.protocol === "http:" && parsed.hostname === "localhost"
  if (parsed.protocol !== "https:" && !local) {
    throw new Error(`VITE_WALLET_URL must be https (http://localhost for a local pair), got ${url}`)
  }
  return parsed.origin
}

/**
 * The wallet's sign-in. An account lives in the wallet, not here: the campaign reserves a name and
 * hands over, and every "Sign in" on this site hands over too rather than rebuilding a session it
 * has no use for.
 */
/** The wallet's sign-in. A tag the caller knows rides along, so the wallet asks for nothing. */
export function openWalletEnter(handle?: string): void {
  const query = handle ? `?handle=${encodeURIComponent(handle)}` : ""
  window.location.assign(`${walletBaseUrl()}/enter${query}`)
}

/** The wallet's origin: the host the hand-off key cookie is shared with. */
export function walletOrigin(): string {
  return walletOriginFrom(walletBaseUrl())
}

/** The last successful reservation: what the wallet's deposit-terms modal quotes before any
 * passkey prompt. Hints only; the wallet's own `/domain/sign` decides. */
export interface ReservationHint {
  handle: string
  /** The claim carried a campaign fee waiver. */
  free: boolean
  /** When the name was reserved, unix ms: the free-tag window runs from here when the claim
   * server reported no hold. */
  reservedAt?: number
  /** End of the claim server's hold, unix ms. Anchored at the FIRST reserve, so a re-reserve
   * inside a live hold reports the original end. */
  holdEndsAt?: number
}

/** How long a reserved tag is held. The landing page and the waitlist screen both quote it, so the
 * number a user is shown is the number that is enforced. */
export const FREE_TAG_WINDOW_DAYS = RESERVATION_HOLD_DAYS
export const FREE_TAG_WINDOW_MS = FREE_TAG_WINDOW_DAYS * 24 * 60 * 60 * 1000

/** Public material of the passkey the campaign created, letting the wallet assert that one
 * credential and pick the right recovered key instead of running a second assertion. */
export interface PasskeyHint {
  /** base64url credential id */
  credentialId: string
  /** raw 64-byte x||y public key, hex, no 0x; absent when only an assertion was seen */
  pubkeyHex?: string
  /** the transports the creation response reported; absent when only an assertion was seen */
  transports?: readonly string[]
}

export function rememberReservation(hint: ReservationHint): void {
  try {
    localStorage.setItem(RESERVATION_KEY, JSON.stringify({ rpId: rpId(), hint }))
  } catch {
    // Best-effort: without it the wallet just asks for the terms itself.
  }
}

function storedReservation(handle: string): ReservationHint | null {
  try {
    const raw = localStorage.getItem(RESERVATION_KEY)
    const stored = raw ? (JSON.parse(raw) as { rpId?: string; hint?: ReservationHint }) : null
    if (stored?.rpId !== rpId()) {
      localStorage.removeItem(RESERVATION_KEY)
      return null
    }
    const hint = stored.hint
    return hint?.handle === handle ? hint : null
  } catch {
    return null
  }
}

/**
 * `/claim/<handle>?entry=passkey&src=campaign[&fee=waived&until=…&cred=…&pk=…]` on the wallet's
 * origin. `entry` says the passkey exists; `src` is a constant cohort label for the wallet's
 * analytics entry breakdown (never a per-user id); the rest are the hints above, each omitted when
 * unknown, with `until` the hold's end in unix seconds. The wallet re-signs the schedule with the
 * claim server, so no amounts ride the link.
 *
 * `tagEarned` says which route the user took. The free-tag hint rides on it, so the paid route
 * cannot hand the wallet a waiver: a reservation may carry a free quote from before the tag was
 * gated on earning it, and passing that through is what made the paid button register for nothing.
 */
export function buildWalletHandoffUrl(
  base: string,
  handle: string,
  reservation: ReservationHint | null,
  passkey: PasskeyHint | null,
  tagEarned: boolean,
): string {
  const params = new URLSearchParams({ entry: "passkey", src: "campaign", rp: rpId() })
  // Earning happens after reservation. Its old quote cannot suppress the earned-route hint;
  // the wallet re-signs against account-service's entitlement before revealing a deposit address.
  if (tagEarned) params.set("fee", "waived")
  if (reservation?.holdEndsAt !== undefined) {
    params.set("until", String(Math.floor(reservation.holdEndsAt / 1000)))
  }
  if (passkey) {
    params.set("cred", passkey.credentialId)
    if (passkey.pubkeyHex) params.set("pk", passkey.pubkeyHex)
  }
  return `${base}/claim/${encodeURIComponent(handle)}?${params}`
}

/** End of `handle`'s free-tag window, unix ms; null when nothing is reserved under that name. The
 * claim server's hold is the answer when it reported one; the window from the reserve stands in
 * otherwise. */
export function freeTagWindowEndsAt(handle: string): number | null {
  const hint = storedReservation(handle)
  if (hint?.holdEndsAt !== undefined) return hint.holdEndsAt
  return hint?.reservedAt === undefined ? null : hint.reservedAt + FREE_TAG_WINDOW_MS
}

export function walletHandoffUrl(handle: string, tagEarned = false): string {
  return buildWalletHandoffUrl(
    walletBaseUrl(),
    handle,
    storedReservation(handle),
    passkeyHandoffHint(),
    tagEarned,
  )
}

/**
 * The hand-off for a reminder email's claim link. The link names a tag, not a passkey, and this
 * origin's passkey hint may be another account's, so none rides: `choose=1` has the wallet ask for
 * any passkey on the RP instead of answering with one it already holds.
 */
export function claimLinkHandoffUrl(handle: string): string {
  const url = buildWalletHandoffUrl(walletBaseUrl(), handle, storedReservation(handle), null, false)
  return `${url}&choose=1`
}
