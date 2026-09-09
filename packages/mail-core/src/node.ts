/**
 * The Node entry: everything in `./index`, plus the two shapes a server-side caller needs that a
 * browser cannot give it.
 *
 * `bodyHash` is synchronous, and WebCrypto's digest is not. Callers on this side compare a hash
 * inside a `find` over repair candidates and inside a template literal, so the seam's async hash
 * cannot serve them. `node:crypto` appears here and nowhere else in the package, and never on a
 * path the extension imports.
 */

import { createHash } from "node:crypto"

import { binaryToBytes } from "./bytes"
import { canonicalizeBody, type Canonicalization } from "./canonicalize"

export * from "./index"

/** RFC 6376 5.4.2. Trailing empty lines go; a simple body always ends with one CRLF. */
export function canonicaliseBody(body: string, mode: Canonicalization): Buffer {
  return Buffer.from(binaryToBytes(canonicalizeBody(body, mode)))
}

export const bodyHash = (body: string, mode: Canonicalization): string =>
  createHash("sha256").update(canonicaliseBody(body, mode)).digest("base64")
