/**
 * QR-payload utilities shared between the QR display (profile + home)
 * and the in-app scanner. Kept as a leaf helper so both tab routes
 * import the same parser instead of drifting.
 */

/**
 * Build the canonical QR payload for a user tag.
 *
 * Encodes a full `https://<tag>.zk.money` URL so a generic camera-app
 * scan can (once we wire up deep links) open the wallet. The host
 * mirrors the user-handle format displayed elsewhere in the app
 * (`@<tag>.zk.money`).
 */
export function buildUserQRPayload(bareTag: string): string {
  const slug = bareTag || "me"
  return `https://${slug}.zk.money`
}

/**
 * Drop the scheme so the label under a QR reads as a friendly handle
 * rather than a URL.
 */
export function qrPayloadDisplayLabel(payload: string): string {
  return payload.replace(/^https?:\/\//, "")
}

/**
 * Parse a bare user tag out of a QR-code payload.
 *
 * The wallet's current QR encodes `https://<tag>.zk.money`, but we accept
 * several flavours so older QR codes and handles copied from chat keep
 * working:
 *
 *   • `https://<tag>.zk.money` / `http://<tag>.zk.money` — current form
 *     (with an optional trailing slash, query, or fragment).
 *   • `<tag>.zk.money` — bare host, no scheme. The pre-https build of
 *     the QR generator emitted handles in this shape.
 *   • `@<tag>.zk.money` — handle as displayed in chat / contacts.
 *   • `zkmoney/pay/me/<tag>` — legacy custom-scheme payload from an
 *     earlier build, kept here so older QRs still resolve.
 *
 * Tag chars match `normalizeTag` upstream (alphanum + `_-`). The result
 * is lowercased for canonical lookup against `ContactStorage`. Returns
 * `null` for anything unrecognised so the caller can ignore foreign QR
 * codes without crashing.
 */
export function parseUserTagFromQRPayload(payload: string): string | null {
  if (!payload) return null

  // Strip whitespace and a leading `@` so handles pasted from chat
  // ("@honk.zk.money") parse alongside QR URLs.
  const cleaned = payload.trim().replace(/^@/, "")

  // `<tag>.zk.money` with optional `https?://` prefix and trailing
  // slash / query / fragment. Unknown paths are not bare user tags.
  const hostMatch = cleaned.match(/^(?:https?:\/\/)?([a-z0-9_-]+)\.zk\.money\/?(?:[?#].*)?$/i)
  if (hostMatch) return hostMatch[1].toLowerCase()

  // Legacy custom-scheme payload from earlier builds.
  const legacyMatch = cleaned.match(/^zkmoney\/pay\/me\/([a-z0-9_-]+)$/i)
  if (legacyMatch) return legacyMatch[1].toLowerCase()

  return null
}

/**
 * Encrypted-connect handshake link (QR / contact handshake, v4).
 *
 * Shape: `{name}.zk.money/connect#<handle>.<key>`
 *
 *   • `<handle>` — the ≥128-bit-random connect locator the server stores the
 *     ciphertext under. base64url / hex; never contains a `.`.
 *   • `<key>` — the AEAD decryption key, base64url-encoded. Lives ONLY in
 *     the hash fragment so it never reaches the server (the fragment is
 *     not sent on an HTTP request). Never contains a `.`.
 *
 * The fragment carries `<handle>.<key>` joined by a single `.`. Because
 * both halves draw from the base64url/hex alphabet (`A-Za-z0-9_-`) which
 * excludes `.`, the dot is an unambiguous delimiter — first-`.` and
 * last-`.` coincide since neither side can contain one. We split on the
 * first (== only) `.` and treat everything after it as the key, so the
 * decryption key is never truncated or dropped.
 *
 * `name` is optional for forward-compat with the v5 name-less /
 * non-discoverable form; when absent the host collapses to a bare
 * `zk.money` (the scanner reads identity from the connect, not the host).
 */
const CONNECT_TOKEN = /^[A-Za-z0-9_-]+$/

export function buildConnectLink(name: string | undefined, handle: string, key: string): string {
  const host = name ? `${name}.zk.money` : "zk.money"
  return `${host}/connect#${handle}.${key}`
}

/**
 * Parse an encrypted-connect handshake link into its parts, or `null` for
 * anything that is not a well-formed `/connect#<handle>.<key>` link.
 *
 * Strict on purpose: a plain `{tag}.zk.money` user link returns `null`
 * here (it has no `/connect` path and no fragment), so the scan handler can
 * try `parseConnectLink` first and only fall back to the legacy bare-tag
 * parser — which otherwise greedily matches ANY `*.zk.money` URL — when
 * this returns `null`. Foreign hosts, a missing fragment, a missing
 * `.` delimiter, or out-of-charset tokens all yield `null`.
 *
 */
export function parseConnectLink(
  payload: string,
): { name?: string; handle: string; key: string } | null {
  if (!payload) return null

  const cleaned = payload.trim().replace(/^@/, "")

  // Require the `/connect#<fragment>` shape. The optional leading
  // `https?://` and optional `<name>.` subdomain mirror the bare-tag
  // parser's tolerance; the fragment is mandatory (the key lives there).
  const match = cleaned.match(/^(?:https?:\/\/)?(?:([a-z0-9_-]+)\.)?zk\.money\/connect#(.+)$/i)
  if (!match) return null

  const name = match[1] // undefined for the name-less form
  const fragment = match[2]

  // Split `<handle>.<key>` on the single `.` delimiter. Both tokens are
  // dot-free base64url/hex, so the first dot is the only dot.
  const dot = fragment.indexOf(".")
  if (dot <= 0) return null

  const handle = fragment.slice(0, dot)
  const key = fragment.slice(dot + 1)
  if (!handle || !key) return null
  if (!CONNECT_TOKEN.test(handle) || !CONNECT_TOKEN.test(key)) return null

  return name ? { name, handle, key } : { handle, key }
}
