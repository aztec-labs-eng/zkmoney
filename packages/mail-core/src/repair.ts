/**
 * Undoing an inbound gateway's edit to a signed body.
 *
 * A SEARCH, not a rewrite. Any reconstruction whose canonicalised body hashes to the signed `bh=`
 * IS the original, since producing a different one is a SHA-256 collision, so candidates can be
 * speculative and the hash is the only referee. The delivered bytes are never modified: the caller
 * keeps whichever candidate hashed, and the store keeps what actually arrived.
 */

import { binaryToBytes, bytesToBinary, decodeBase64, encodeBase64, equalBytes } from "./bytes"
import { canonicalizeBody, type Canonicalization } from "./canonicalize"
import type { MailCoreCrypto } from "./crypto"

export interface Repair {
  name: string
  body: string
}

/**
 * A boundary nodemailer generated, which is how an inbound gateway that RE-SERIALISED the message
 * signs itself. Trustifi does this to some mail rather than appending to it, and the difference is
 * total: an appended footer can be stripped back off, but a rebuilt message has a fresh random
 * boundary, its own part ordering and its own line wrapping, so the octets the sender signed are
 * gone. There is nothing to reconstruct and no repair can help.
 *
 * Worth detecting anyway, because "your gateway rebuilt this" and "someone altered this" are the
 * same body-hash failure and only one of them is about the message.
 */
const NODEMAILER_BOUNDARY = /_NmP-[0-9a-f]{8,}-Part_\d/

/** True when an inbound gateway re-serialised the message, destroying the signed bytes. */
export function wasRebuilt(body: string): boolean {
  return NODEMAILER_BOUNDARY.test(body)
}

/** The Trustifi footer, appended verbatim to the HTML part. Measured identical across 21 messages. */
const TRUSTIFI = '<br style="clear: both;"> <br style="clear: both;"> <div id="trustifiTDFooter"'

/** Candidate reconstructions, cheapest first. The caller keeps whichever one hashes correctly. */
export function repairCandidates(body: string): Repair[] {
  const out: Repair[] = [{ name: "none", body }]

  // The footer sitting in the body as sent. Only reachable when the part is 7bit, 8bit or
  // quoted-printable; the base64 case below has to decode first. Both are common, and a repair that
  // only knew the encoded one reported "the message was altered" for the other.
  const plain = body.indexOf(TRUSTIFI)
  if (plain > 0) out.push({ name: "trustifi-footer-plain", body: body.slice(0, plain) })

  // Line scan rather than a regex: a nested-quantifier pattern over a multi-hundred-KB base64
  // block recurses deeply enough to exhaust the stack.
  const isB64 = (l: string) => l.length >= 40 && /^[A-Za-z0-9+/=]+$/.test(l)
  const lines = body.split("\n")
  let run: string[] = []
  const blocks: string[] = []
  for (const line of lines) {
    const l = line.endsWith("\r") ? line.slice(0, -1) : line
    if (isB64(l)) run.push(l)
    else {
      if (run.length > 1) blocks.push(run.join("\n"))
      run = []
    }
  }
  if (run.length > 1) blocks.push(run.join("\n"))

  for (const joined of blocks) {
    const bytes = decodeBase64(joined.replace(/[^A-Za-z0-9+/=]/g, ""))
    if (bytes === null) continue
    const decoded = bytesToBinary(bytes)
    const at = decoded.indexOf(TRUSTIFI)
    if (at < 0) continue
    const width = joined.split("\n")[0].length
    const re = encodeBase64(binaryToBytes(decoded.slice(0, at)))
    const wrapped: string[] = []
    for (let i = 0; i < re.length; i += width) wrapped.push(re.slice(i, i + width))
    // Reproduce the delivered line terminator so the reconstruction is byte-comparable.
    const nl = body.includes("\r\n") ? "\r\n" : "\n"
    out.push({
      name: "trustifi-footer",
      body: body.replace(joined.split("\n").join(nl), wrapped.join(nl)),
    })
  }
  return out
}

/**
 * The candidate whose canonicalised body hashes to `bh=`, or null when none does.
 *
 * A hash match IS proof the candidate is the signed body, so this is what every caller reading an
 * amount or an account number out of a message must go through first.
 */
export async function matchBody(
  bodyHash: Uint8Array,
  canonicalization: Canonicalization,
  candidates: readonly Repair[],
  engine: MailCoreCrypto,
): Promise<Repair | null> {
  for (const candidate of candidates) {
    const canonical = canonicalizeBody(candidate.body, canonicalization)
    if (equalBytes(await engine.sha256(binaryToBytes(canonical)), bodyHash)) return candidate
  }
  return null
}
