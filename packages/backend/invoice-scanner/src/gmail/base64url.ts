/**
 * Gmail returns `raw` as base64url (RFC 4648 §5) of the whole RFC 2822 message.
 *
 * Decode it to BYTES. A decode that passes through a JS string is lossy for every part that is not
 * valid UTF-8 — a Latin-1 header, an 8-bit body, a binary attachment — and each replacement
 * character changes the canonicalised body. One changed byte is the difference between a DKIM body
 * hash that verifies and one that does not, which is the whole point of fetching raw.
 */

const BASE64 = /^[A-Za-z0-9_+/-]*={0,2}$/

/** Base64 is 4 characters per 3 bytes; padding contributes none. */
function decodedLength(compact: string): number {
  const body = compact.replace(/=+$/, "")
  return Math.floor((body.length * 3) / 4)
}

export function decodeBase64Url(encoded: string): Uint8Array {
  // Gmail does not wrap the value, but a proxy that reformats JSON might.
  const compact = encoded.replace(/[\r\n\t ]/g, "")
  if (!BASE64.test(compact)) throw new Error("gmail raw is not base64url")
  const body = compact.replace(/=+$/, "")
  // A 4n+1 group encodes no whole byte; a decoder that accepts it has been fed a truncated value.
  if (body.length % 4 === 1) throw new Error("gmail raw has a truncated base64url group")

  const buf = Buffer.from(compact, "base64url")
  // Node's decoder is lenient: it drops what it cannot read rather than throwing, and a dropped
  // character shifts every byte after it. Comparing lengths is the cheap check that catches it.
  if (buf.length !== decodedLength(compact)) throw new Error("gmail raw decoded short")
  return new Uint8Array(buf)
}
