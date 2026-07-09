/**
 * Paylink-URL helpers shared between the deeplink handler
 * (`usePaylinkDeeplink`) and the claim sheet (`ClaimPaylinkNative`).
 *
 * A payment link is `<DOMAIN>/claim#<payload>` and a payment request is
 * `<DOMAIN>/request#<payload>`, where `<payload>` is the base64url inline-CBOR
 * paylink params (see `PaylinkService.parsePaylinkUrl`, which decodes the
 * fragment and nothing else). The payload rides entirely in the URL **fragment**
 * so it never reaches any server. Two entry shapes resolve to the same link:
 *
 *   • Universal link — `https://paylink.zk.money/claim#<payload>`
 *   • Custom scheme  — `zkmoney://claim/#<payload>` (testable without a verified AASA)
 *
 * Everything here is pure string work — no decryption, no network — so the
 * deeplink handler can recognise + normalise a link cheaply before deciding to
 * present the claim sheet.
 */

// Prod host plus any env subdomain (`paylink.test.zk.money`, `paylink.staging.zk.money`) — kept in
// sync with the AASA / entitlements / DNS / backend allowlist, all of which register those hosts.
const PAYLINK_HOST_RE = /^paylink\.([a-z0-9-]+\.)?zk\.money$/i
const CANONICAL_BASE = "https://paylink.zk.money"

export type PaylinkKind = "claim" | "request"

function isPaylinkHost(hostname: string): boolean {
  return PAYLINK_HOST_RE.test(hostname)
}

/**
 * Rewrite the `zkmoney://<kind>/#<payload>` custom scheme to its canonical https
 * form BEFORE parsing. RN's `URL` is reliable on https but flaky on non-special
 * custom schemes, so we never hand it a `zkmoney://` URL directly.
 */
function toHttpsForParse(raw: string): string {
  if (raw.startsWith("zkmoney://")) {
    return `${CANONICAL_BASE}/${raw.slice("zkmoney://".length)}`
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
 * True when `url` is a paylink — either a `paylink.*.zk.money` universal link
 * (prod or an env subdomain) or the `zkmoney://` custom scheme. Distinct from
 * the `<tag>.zk.money` handshake/QR links, which use a different host.
 */
export function isPaylinkUrl(url: string): boolean {
  if (url.startsWith("zkmoney://")) return true
  try {
    return isPaylinkHost(new URL(url).hostname)
  } catch {
    return false
  }
}

/**
 * Which paylink flavour a URL addresses — `claim` (funds to collect) or
 * `request` (a bill to pay) — from its `/claim` or `/request` path. `null` for a
 * non-paylink URL or an unrecognised path.
 */
export function paylinkKind(url: string): PaylinkKind | null {
  if (!isPaylinkUrl(url)) return null
  try {
    const path = new URL(toHttpsForParse(url)).pathname.replace(/\/+$/, "")
    if (path === "/claim") return "claim"
    if (path === "/request") return "request"
    return null
  } catch {
    return null
  }
}

/**
 * Normalise a **claim** paylink (any accepted shape) to the canonical
 * `https://paylink.zk.money/claim#<payload>` form so the claim sheet always
 * feeds `PaylinkService.parsePaylinkUrl` the same (proven) https input. Returns
 * `null` for a request link or anything that isn't a recognisable claim paylink.
 */
export function canonicalPaylinkUrl(url: string): string | null {
  if (paylinkKind(url) !== "claim") return null
  const p = payload(url)
  if (!p) return null
  // Preserve the originating host (prod vs test) for https links; the custom scheme carries no
  // host, so it normalises to the prod base. `parsePaylinkUrl` reads only the fragment either way.
  const base = url.startsWith("zkmoney://") ? CANONICAL_BASE : new URL(url).origin
  return `${base}/claim#${p}`
}

/**
 * Normalise a **request** paylink (any accepted shape) to the canonical
 * `https://paylink.zk.money/request#<payload>` form so the request-fulfill
 * flow always feeds `decodeRequestInline` the same https input. Returns `null`
 * for a claim link or anything that isn't a recognisable request paylink.
 */
export function canonicalRequestUrl(url: string): string | null {
  if (paylinkKind(url) !== "request") return null
  const p = payload(url)
  if (!p) return null
  const base = url.startsWith("zkmoney://") ? CANONICAL_BASE : new URL(url).origin
  return `${base}/request#${p}`
}
