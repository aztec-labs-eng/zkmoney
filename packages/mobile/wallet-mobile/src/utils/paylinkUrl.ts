/**
 * Paylink-URL helpers shared between the deeplink handler
 * (`usePaylinkDeeplink`) and the claim sheet (`ClaimPaylinkNative`).
 *
 * A payment link is `<DOMAIN>/#<payload>` where `<payload>` is the base64url
 * inline-CBOR paylink params (see `PaylinkService.parsePaylinkUrl`, which
 * decodes the fragment and nothing else). The payload rides entirely in the
 * URL **fragment** so it never reaches any server. Two entry shapes resolve
 * to the same link:
 *
 *   • Universal link — `https://claim.zk.money/#<payload>`
 *   • Custom scheme  — `zkmoney://claim/#<payload>` (testable without AASA)
 *
 * Everything here is pure string work — no decryption, no network — so the
 * deeplink handler can recognise + normalise a link cheaply before deciding
 * to present the claim sheet.
 */

const PAYLINK_HOST = "claim.zk.money"
const CANONICAL_BASE = "https://claim.zk.money"

/**
 * Rewrite the `zkmoney://[claim/]#<payload>` custom scheme to its canonical
 * https form BEFORE parsing. RN's `URL` is reliable on https but flaky on
 * non-special custom schemes, so we never hand it a `zkmoney://` URL directly.
 */
function toHttpsForParse(raw: string): string {
  if (raw.startsWith("zkmoney://")) {
    const rest = raw.slice("zkmoney://".length).replace(/^claim\/?/, "")
    return `${CANONICAL_BASE}/${rest}`
  }
  return raw
}

function payload(raw: string): string | null {
  try {
    const fragment = new URL(toHttpsForParse(raw)).hash.replace(/^#/, "")
    return fragment || null
  } catch {
    return null
  }
}

/**
 * True when `url` is a payment link — either the `claim.zk.money` universal
 * link or the `zkmoney://` custom scheme. Distinct from the `<tag>.zk.money`
 * handshake/QR links, which use a different host.
 */
export function isPaylinkUrl(url: string): boolean {
  if (url.startsWith("zkmoney://")) return true
  try {
    const u = new URL(url)
    return u.hostname.toLowerCase() === PAYLINK_HOST
  } catch {
    return false
  }
}

/**
 * Normalise any accepted paylink shape to the canonical
 * `https://claim.zk.money/#<payload>` form so the claim sheet always feeds
 * `PaylinkService.parsePaylinkUrl` the same (proven) https input regardless of
 * whether the link arrived via universal link or the `zkmoney://` scheme.
 * Returns `null` if the URL isn't a recognisable paylink.
 */
export function canonicalPaylinkUrl(url: string): string | null {
  if (!isPaylinkUrl(url)) return null
  const p = payload(url)
  if (!p) return null
  return `${CANONICAL_BASE}/#${p}`
}

/**
 * The **actionable** form of a paylink — the `zkmoney://claim/#<payload>`
 * custom scheme — used wherever the link is handed to another app/person
 * (copy, share) so it opens the app directly. The UI keeps **displaying** the
 * clean `https://claim.zk.money/…` form; only the copied/shared value differs.
 *
 * TEMPORARY: this is a stopgap until the `claim.zk.money` universal link is
 * properly set up (AASA host file + verification); at that point this helper
 * should be reverted to return the input unchanged so the https link is used
 * everywhere again. A non-paylink URL is returned unchanged (safe no-op).
 */
export function deeplinkPaylinkUrl(url: string): string {
  if (!isPaylinkUrl(url)) return url
  const p = payload(url)
  if (!p) return url
  return `zkmoney://claim/#${p}`
}
