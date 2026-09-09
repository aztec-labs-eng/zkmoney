/**
 * The exact bytes the signer ran RSA over, plus where each field sits inside them.
 *
 * This is the one place the prover restates the reference verifier instead of calling it: the
 * canonicalisation in `mailcore/dkim.ts` is internal, and the circuit needs both the preimage and
 * byte offsets into it that only the assembler knows. Two rules carry the whole thing, and getting
 * either wrong reports zero passes on real mail:
 *
 *   - header fields are consumed BOTTOM-UP, so a name repeated in `h=` takes the LAST instance in
 *     the message first, and a name in `h=` with no instance left contributes nothing at all —
 *     not an empty field;
 *   - the `b=` value is emptied on the signature BEING VERIFIED, not on the first DKIM-Signature
 *     field, or a message carrying two signatures fails both.
 *
 * Neither is trusted to stay right. `verifySignature` below is the referee — a preimage that does
 * not RSA-verify under the signer's published key is discarded, so an assembly bug fails loudly and
 * can never reach a proof — and `test/preimage.test.ts` pins the output byte for byte against the
 * ten preimages the reference itself produced, including one vector per rule.
 *
 * Offsets are byte offsets. The block is held as latin1, where one character is one byte, which is
 * also the encoding the reference reads and the encoding that makes '£' a single byte.
 */

import { createVerify } from "node:crypto"

import type { Signature } from "./oracle.js"

/** One canonicalised field inside the preimage. */
export interface SignedField {
  /** Lowercased field name, whatever the canonicalisation. */
  name: string
  /** Byte offset of the field's first byte inside the preimage. */
  start: number
  length: number
  /** The canonicalised field itself, so a tag inside it can be located without re-slicing. */
  text: string
}

export interface Preimage {
  bytes: Buffer
  fields: SignedField[]
  /** Index into `fields` of the DKIM-Signature field being verified. Always the last one. */
  self: number
}

interface RawHeader {
  name: string
  /** The field as it appears, folding and all. `simple` canonicalisation signs exactly this. */
  raw: string
  /** Value only, continuation lines joined. What `relaxed` canonicalisation works from. */
  value: string
}

function headerList(block: string): RawHeader[] {
  const out: RawHeader[] = []
  // A field ends at a newline NOT followed by whitespace; anything else is a continuation.
  for (const field of block.split(/\r?\n(?![ \t])/)) {
    const colon = field.indexOf(":")
    if (colon < 0) continue
    out.push({
      name: field.slice(0, colon),
      raw: field,
      value: field.slice(colon + 1).replace(/\r?\n[ \t]+/g, " "),
    })
  }
  return out
}

const canonHeader = (h: RawHeader, mode: "simple" | "relaxed"): string =>
  mode === "relaxed" ? `${h.name.toLowerCase()}:${h.value.replace(/\s+/g, " ").trim()}` : h.raw

/** Empty the `b=` value, leaving the tag. Signed over the signature itself, minus its own bytes. */
const stripB = (text: string): string => text.replace(/([;\s]b=)[^;]*/i, "$1")

/**
 * Assemble the preimage for one signature on one message.
 *
 * `block` is the raw header block as delivered — folded, not unfolded — and `index` counts
 * DKIM-Signature fields in document order.
 */
export function signedPreimage(block: string, sig: Signature, index: number): Preimage {
  const all = headerList(block)

  const pools = new Map<string, RawHeader[]>()
  for (const h of all) {
    const key = h.name.toLowerCase()
    const pool = pools.get(key)
    if (pool) pool.push(h)
    else pools.set(key, [h])
  }

  const parts: { name: string; text: string }[] = []
  for (const name of sig.h) {
    const taken = pools.get(name.toLowerCase())?.pop()
    if (taken) parts.push({ name: name.toLowerCase(), text: canonHeader(taken, sig.headerCanon) })
  }

  const self = all.filter((h) => h.name.toLowerCase() === "dkim-signature")[index]
  if (!self) throw new Error(`no DKIM-Signature field at index ${index}`)
  parts.push({
    name: "dkim-signature",
    text: canonHeader(
      { name: self.name, raw: stripB(self.raw), value: stripB(self.value) },
      sig.headerCanon,
    ),
  })

  const fields: SignedField[] = []
  let start = 0
  for (const part of parts) {
    fields.push({ name: part.name, start, length: part.text.length, text: part.text })
    // The fields are joined with CRLF, and the last one carries no terminator.
    start += part.text.length + 2
  }

  return {
    bytes: Buffer.from(parts.map((p) => p.text).join("\r\n"), "latin1"),
    fields,
    self: fields.length - 1,
  }
}

/**
 * The referee. True means the signer ran RSA over exactly these bytes; forging a different preimage
 * that verifies is an RSA forgery.
 */
export function verifySignature(preimage: Buffer, signature: Buffer, pem: string): boolean {
  try {
    return createVerify("RSA-SHA256").update(preimage).verify({ key: pem }, signature)
  } catch {
    return false
  }
}
