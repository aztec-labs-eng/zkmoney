/**
 * The hand-off to the wallet (packages/web-wallet): the campaign owns picking and reserving a name
 * (registration-fee.md Campaign); the wallet owns the deposit + register step, since only it can
 * derive the SIPA (it needs the wallet's own keys, not this app's reservation credential — see
 * `campaignAccount.ts`). Handing off is a deep link carrying the reserved name to the wallet's
 * signup wizard (`/claim/:handle`, `OnboardingScreen`), on this origin: the wallet is at `/`, the
 * campaign at `/launch`. `entry=passkey` tells the wizard the user already holds the shared
 * passkey, so it leads with entering (the same passkey re-derives the same account there) rather
 * than creating; the wallet then makes its own `/domain/sign` call on the same keyId and subject,
 * which replays the campaign's claim while it is in window.
 *
 * The key material rides beside the link, never in it: the tap writes the passkey's public key,
 * the derived master-key candidates and the creation transports to the hand-off store the wallet
 * takes from (`@obsidion/passkey-web`), so the wallet enters without a second passkey prompt.
 * Everything about that write fails open: no identity on this page (a reloaded screen holds no
 * key), a passkey with no public key, or a refused store leaves the wallet to run its ceremony.
 */

import {
  validateHandoffMaterial,
  writeHandoffMaterial,
  type HandoffMaterial,
} from "@obsidion/passkey-web"
import { RESERVATION_HOLD_DAYS } from "../../lib/registration/constants"
import {
  currentCampaignIdentity,
  passkeyHandoffHint,
  rpId,
  type CampaignIdentity,
} from "./campaignAccount"
import { beginWalletSignIn, walletEnterUrl } from "./walletSignIn"

const RESERVATION_KEY = "lcw.reservation"

/**
 * The wallet's base URL: empty, so every link is root-relative on this origin, unless
 * VITE_WALLET_URL names a wallet served elsewhere (local work against a wallet on another port).
 */
function walletBaseUrl(): string {
  return (import.meta.env.VITE_WALLET_URL || "").replace(/\/$/, "")
}

/**
 * An explicit wallet URL's origin, once it has passed the rule for a recipient of key material:
 * https, or http://localhost for a local pair. A plain-http or opaque ("null") origin is refused.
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
 * hands over, and every "Sign in" on this site hands over too. The intent it carries lets the
 * wallet bring a reservation owner back signed in here (`walletSignIn.ts`).
 */
export function openWalletEnter(): void {
  window.location.assign(walletEnterUrl(walletBaseUrl(), beginWalletSignIn()))
}

/** The last successful reservation: what the wallet's deposit-terms modal quotes before any
 * passkey prompt. Hints only; the wallet's own `/domain/sign` decides. */
export interface ReservationHint {
  handle: string
  /** The claim carried a campaign fee waiver. */
  free: boolean
  /** NameClaim deadline, unix seconds. */
  deadline?: string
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
 * `/claim/<handle>?entry=passkey&src=campaign[&fee=waived&until=…&cred=…&pk=…]` under `base`.
 * `entry` says the passkey exists; `src` is a constant cohort label for the wallet's analytics
 * entry breakdown (never a per-user id); the rest are the hints above, each omitted when unknown.
 * The wallet re-signs the schedule with the claim server, so no amounts ride the link.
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
  const params = new URLSearchParams({ entry: "passkey", src: "campaign" })
  // Earning happens after reservation. Its old quote cannot suppress the earned-route hint;
  // the wallet re-signs against account-service's entitlement before revealing a deposit address.
  if (tagEarned) params.set("fee", "waived")
  if (reservation?.deadline) params.set("until", reservation.deadline)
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

/** The material the wallet's store takes for `identity`, or null when this page cannot vouch for
 * the passkey's public key. Validated by the shared schema before anything is written. */
export function handoffMaterialFor(identity: CampaignIdentity): HandoffMaterial | null {
  if (!identity.passkey.pubkeyHex) return null
  const verdict = validateHandoffMaterial(
    {
      v: 1,
      derivedAt: identity.derivedAt,
      rpId: rpId(),
      credentialId: identity.passkey.credentialId,
      pubkeyHex: `0x${identity.passkey.pubkeyHex}`,
      candidates: identity.candidates,
      ...(identity.passkey.transports ? { transports: identity.passkey.transports } : {}),
    },
    { rpId: rpId() },
  )
  return verdict.ok ? verdict.material : null
}

/** How the hand-off reaches the browser, so tests stand fakes in. */
export type HandoffHost = {
  open: (url: string) => void
  write: (material: HandoffMaterial) => Promise<void>
}

const browserHost = (): HandoffHost => ({
  open: (url) => void window.open(url, "_blank", "noopener"),
  write: writeHandoffMaterial,
})

/**
 * The hand-off tap: leave the key material for the wallet if it can be, then open the wallet, in
 * that order and in the same task, so the popup is never delayed by the write. The write is not
 * awaited: the wallet waits for it and listens for it. A write that throws still opens.
 */
export function openWalletHandoff(
  handle: string,
  tagEarned = false,
  host: HandoffHost = browserHost(),
): void {
  try {
    const identity = currentCampaignIdentity()
    const material = identity && handoffMaterialFor(identity)
    if (material) host.write(material).catch(() => {})
  } catch {
    // The material is an optimisation: nothing about it may keep the wallet from opening.
  } finally {
    host.open(walletHandoffUrl(handle, tagEarned))
  }
}
