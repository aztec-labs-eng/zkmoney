/**
 * Paylink-URL helpers shared between the deeplink handler
 * (`usePaylinkDeeplink`) and the claim sheet (`ClaimPaylinkNative`).
 *
 * A payment link is `<DOMAIN>/<hash>#<key>` where `<hash>` is the base64url
 * truncated commitment (the last path segment) and `<key>` is the base64url
 * AES key (the fragment). Two entry shapes resolve to the same link:
 *
 *   • Universal link — `https://claim.zk.money/<hash>#<key>`
 *   • Custom scheme  — `zkmoney://claim/<hash>#<key>` (testable without AASA)
 *
 * `<hash>` is stable across both shapes, so it's the dedupe key for the
 * "Decline + remember" dismissal store. Everything here is pure string work —
 * no decryption, no network — so the deeplink handler can recognise + gate a
 * link cheaply before deciding to present the claim sheet.
 */

const PAYLINK_HOST = "claim.zk.money"
const CANONICAL_BASE = "https://claim.zk.money"

/**
 * Rewrite the `zkmoney://[claim/]<hash>#<key>` custom scheme to its canonical
 * https form BEFORE parsing. RN's `URL` is reliable on https but flaky on
 * non-special custom schemes, so we never hand it a `zkmoney://` URL directly.
 */
function toHttpsForParse(raw: string): string {
  if (raw.startsWith("zkmoney://")) {
    const rest = raw.slice("zkmoney://".length).replace(/^claim\//, "")
    return `${CANONICAL_BASE}/${rest}`
  }
  return raw
}

function parts(raw: string): { hash: string; key: string } | null {
  try {
    const u = new URL(toHttpsForParse(raw))
    const hash = u.pathname.split("/").filter(Boolean).pop() ?? ""
    const key = u.hash.replace(/^#/, "")
    if (!hash || !key) return null
    return { hash, key }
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

/** The stable per-link hash (last path segment), or `null` if unparseable. */
export function paylinkHashFromUrl(url: string): string | null {
  return parts(url)?.hash ?? null
}

/**
 * Normalise any accepted paylink shape to the canonical
 * `https://claim.zk.money/<hash>#<key>` form so the claim sheet always feeds
 * `PaylinkService.parsePaylinkUrl` the same (proven) https input regardless of
 * whether the link arrived via universal link or the `zkmoney://` scheme.
 * Returns `null` if the URL isn't a recognisable paylink.
 */
export function canonicalPaylinkUrl(url: string): string | null {
  if (!isPaylinkUrl(url)) return null
  const p = parts(url)
  if (!p) return null
  return `${CANONICAL_BASE}/${p.hash}#${p.key}`
}

/**
 * The **actionable** form of a paylink — the `zkmoney://claim/<hash>#<key>`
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
  const p = parts(url)
  if (!p) return url
  return `zkmoney://claim/${p.hash}#${p.key}`
}
