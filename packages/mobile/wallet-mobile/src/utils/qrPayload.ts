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
 * Serverless inline-CBOR handshake link (QR / contact handshake, v2).
 *
 * Shape: `{name}.zk.money/connect#<packet>`
 *
 *   • `<packet>` — the WHOLE handshake packet, base64url-encoded CBOR
 *     (see `@obsidion/front-core` `encodeInline`). It rides ONLY in the
 *     hash fragment so it never reaches any web server (the fragment is
 *     not sent on an HTTP request); the scanner decodes it locally. The
 *     base64url alphabet (`A-Za-z0-9_-`) excludes `.` and `#`.
 *
 * There is no server, no handle/key split, and no decryption step anymore —
 * the fragment is a single self-contained token. `name` is optional for the
 * name-less / non-discoverable form; when absent the host collapses to a
 * bare `zk.money` (the scanner reads identity from the decoded packet, not
 * the host).
 */
const CONNECT_TOKEN = /^[A-Za-z0-9_-]+$/

export function buildHandshakeLink(name: string | undefined, packet: string): string {
  const host = name ? `${name}.zk.money` : "zk.money"
  return `${host}/connect#${packet}`
}

/**
 * Parse an inline handshake link into its `{ name?, packet }`, or `null` for
 * anything that is not a well-formed `/connect#<packet>` link.
 *
 * Strict on purpose: a plain `{tag}.zk.money` user link returns `null`
 * here (it has no `/connect` path and no fragment), so the scan handler can
 * try `parseConnectLink` first and only fall back to the legacy bare-tag
 * parser — which otherwise greedily matches ANY `*.zk.money` URL — when
 * this returns `null`. Foreign hosts, a missing fragment, an empty
 * fragment, or out-of-charset tokens all yield `null`. The packet itself is
 * NOT decoded here (that's the front-core codec's job); we only validate the
 * link shape and the fragment charset.
 */
export function parseConnectLink(
  payload: string,
): { name?: string; packet: string } | null {
  if (!payload) return null

  const cleaned = payload.trim().replace(/^@/, "")

  // Require the `/connect#<fragment>` shape. The optional leading
  // `https?://` and optional `<name>.` subdomain mirror the bare-tag
  // parser's tolerance; the fragment is mandatory (the packet lives there).
  const match = cleaned.match(/^(?:https?:\/\/)?(?:([a-z0-9_-]+)\.)?zk\.money\/connect#(.+)$/i)
  if (!match) return null

  const name = match[1] // undefined for the name-less form
  const packet = match[2]

  // The fragment is one base64url token (no dot-split anymore). Reject an
  // out-of-charset fragment so the codec only ever sees plausible input.
  if (!packet || !CONNECT_TOKEN.test(packet)) return null

  return name ? { name, packet } : { packet }
}
