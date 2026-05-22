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
 *     (with an optional trailing path, query, or fragment).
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
  // path / query / fragment.
  const hostMatch = cleaned.match(/^(?:https?:\/\/)?([a-z0-9_-]+)\.zk\.money(?:[/?#].*)?$/i)
  if (hostMatch) return hostMatch[1].toLowerCase()

  // Legacy custom-scheme payload from earlier builds.
  const legacyMatch = cleaned.match(/^zkmoney\/pay\/me\/([a-z0-9_-]+)$/i)
  if (legacyMatch) return legacyMatch[1].toLowerCase()

  return null
}
