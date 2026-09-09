/**
 * Where the circuit looks inside the preimage.
 *
 * `dkim.nr` reads the signing domain, the From domain, the body hash and the expiry out of the
 * header bytes it was given, at offsets the prover supplies. Every one of them is derived here from
 * the assembled preimage and cross-checked against the tag value the reference parsed, so an anchor
 * can only ever point at the thing it claims to.
 *
 * Two refusals are security, not tidiness. A signature whose `h=` does not cover From binds no
 * payee at all — the circuit would read a domain the signer never signed — and a tag value folded
 * across a continuation line has no contiguous byte range to point at, so there is nothing honest
 * to emit.
 */

import { DOMAIN_MAX_LEN, HEADER_MAX_LEN } from "./circuit.js"
import { address, domainOf, type Signature } from "./oracle.js"
import type { Preimage, SignedField } from "./preimage.js"

/** `zkemail::Sequence`. */
export interface Sequence {
  index: number
  length: number
}

export interface Anchors {
  dkimField: Sequence
  fromField: Sequence
  sdid: Sequence
  fromDomain: Sequence
  bodyHashIndex: number
  /** The `x=` value in seconds, or zero when the field carries no `x=` tag. */
  expiry: number
  /** The From domain the anchor covers, so the caller can bind it without re-slicing. */
  fromDomainValue: string
}

const asSequence = (field: SignedField): Sequence => ({ index: field.start, length: field.length })

/**
 * Locate a tag's value inside one canonicalised field.
 *
 * The value must be contiguous and must equal what the reference parsed for that tag; the reference
 * strips whitespace out of a tag value, so a folded one would agree on content and disagree on
 * bytes, and that is exactly the case with no honest anchor.
 */
function tagValue(field: SignedField, tag: string, expected: string): Sequence {
  const m = field.text.match(new RegExp(`(?:^|[;\\s])${tag}=([^;\\s]*)`, "i"))
  if (!m || m[1] !== expected) {
    throw new Error(`${tag}= tag is absent or folded in the signed DKIM-Signature field`)
  }
  return {
    index: field.start + m.index! + m[0].length - m[1].length,
    length: m[1].length,
  }
}

function requireDomainLength(domain: string, label: string): void {
  if (domain.length === 0) throw new Error(`${label} is empty`)
  if (domain.length > DOMAIN_MAX_LEN) {
    throw new Error(`${label} is ${domain.length} bytes, over the circuit's ${DOMAIN_MAX_LEN}`)
  }
}

export function deriveAnchors(preimage: Preimage, sig: Signature): Anchors {
  if (preimage.bytes.length > HEADER_MAX_LEN) {
    throw new Error(
      `signed header block is ${preimage.bytes.length} bytes, over the circuit's ${HEADER_MAX_LEN}`,
    )
  }

  const dkimField = preimage.fields[preimage.self]!
  const fromField = preimage.fields.find((f) => f.name === "from")
  if (!fromField) throw new Error("h= does not cover From, so the signature binds no payee")

  if (/(?:^|[;\s])l=/i.test(dkimField.text)) {
    throw new Error("l= tag rejected")
  }

  const sdid = tagValue(dkimField, "d", sig.d)
  requireDomainLength(sig.d, "signing domain")

  const bodyHash = tagValue(dkimField, "bh", sig.bh)

  const expiryMatch = dkimField.text.match(/(?:^|[;\s])x=([^;\s]*)/i)
  const expiry = expiryMatch ? Number(expiryMatch[1]) : 0
  if (!Number.isSafeInteger(expiry) || expiry < 0) throw new Error("x= tag is not a timestamp")
  if ((sig.x ?? 0) !== expiry) throw new Error("x= tag is folded in the signed field")

  // The value side of `from:`, which is what an address parser expects.
  const fromValue = fromField.text.slice(fromField.text.indexOf(":") + 1)
  const domain = domainOf(address(fromValue))
  if (!domain) throw new Error("the signed From field carries no address")
  requireDomainLength(domain, "From domain")

  const at = fromField.text.lastIndexOf(`@${domain}`)
  if (at < 0) throw new Error("the From domain is not contiguous in the signed field")

  return {
    dkimField: asSequence(dkimField),
    fromField: asSequence(fromField),
    sdid,
    fromDomain: { index: fromField.start + at + 1, length: domain.length },
    bodyHashIndex: bodyHash.index,
    expiry,
    fromDomainValue: domain,
  }
}
