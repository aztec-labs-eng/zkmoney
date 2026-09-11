/**
 * The escrow's DKIM witness, flat, from the preimage `verifyMessage` verified.
 *
 * `invoice_escrow::dkim_seam` takes the witness as `DKIM_WITNESS_FIELDS` field elements rather than
 * as a struct, because an Aztec private function hashes every argument into its own `args_hash` and
 * a 1,024-byte `BoundedVec` is 1,025 arguments carrying one byte each. This packs it the way that
 * module decodes it, and nothing here decides anything: the header is the byte string the signer
 * ran RSA over, and every other value is a pointer into it or a limb of the published key.
 *
 * A wrong pointer fails loudly. `invoice_dkim::verify_dkim` re-hashes the header and reads the
 * signing domain, the From domain, `bh=` and `x=` out of it at the offsets given here, so an offset
 * that does not land where it claims is an assertion inside the circuit rather than a wrong claim.
 */

import type { SignedPreimage } from "@obsidion/mail-core"
import { poseidon2Hash } from "@zkpassport/poseidon2"

import { toField } from "./field"
import { payeeDomainHash } from "./sender"

/** `invoice_dkim::HEADER_MAX_LEN`. */
export const HEADER_MAX_LEN = 1024

/** `dkim_seam::HEADER_PACK_BYTES` — 31 keeps the packing injective under BN254. */
export const HEADER_PACK_BYTES = 31

export const HEADER_FIELDS = Math.ceil(HEADER_MAX_LEN / HEADER_PACK_BYTES)

/** `zkemail::KEY_LIMBS_2048`: the slots every key and signature occupy in the flat witness. */
export const KEY_LIMBS_2048 = 18

/** RSA widths the escrow verifies, `invoice_dkim::key::EitherKey`. */
export const SUPPORTED_RSA_BITS = [1024, 2048] as const
export type RsaBits = (typeof SUPPORTED_RSA_BITS)[number]

/** Limbs a key of each width fills, low first. The rest of its slots stay zero. */
export const KEY_LIMBS: Record<RsaBits, number> = { 1024: 9, 2048: KEY_LIMBS_2048 }

/** The width the escrow verifies a key of `bits` at, or null for a key it cannot take. */
export const rsaWidth = (bits: number): RsaBits | null =>
  SUPPORTED_RSA_BITS.find((supported) => supported === bits) ?? null

/** `dkim_seam`'s layout. Each `Sequence` is an `(index, length)` pair. */
export const HEADER_LEN_AT = HEADER_FIELDS
export const SIGNATURE_AT = HEADER_LEN_AT + 1
export const MODULUS_AT = SIGNATURE_AT + KEY_LIMBS_2048
export const REDC_AT = MODULUS_AT + KEY_LIMBS_2048
export const DKIM_FIELD_AT = REDC_AT + KEY_LIMBS_2048
export const FROM_FIELD_AT = DKIM_FIELD_AT + 2
export const BODY_HASH_INDEX_AT = FROM_FIELD_AT + 2
export const SDID_AT = BODY_HASH_INDEX_AT + 1
export const FROM_DOMAIN_AT = SDID_AT + 2
export const EXPIRY_AT = FROM_DOMAIN_AT + 2

/** `dkim_seam::DKIM_WITNESS_FIELDS`. */
export const DKIM_WITNESS_FIELDS = EXPIRY_AT + 1

/** `invoice_dkim::DKIM_FIELD_MAX_LEN`. */
const DKIM_FIELD_MAX_LEN = 300

/** `invoice_dkim::DOMAIN_MAX_LEN`. */
const DOMAIN_MAX_LEN = 64

/** `zkemail::BODY_HASH_BASE64_LENGTH`. */
const BODY_HASH_BASE64_LENGTH = 44

/** noir-bignum v0.10.0's `BARRETT_REDUCTION_OVERFLOW_BITS`. A stale term is unsatisfiable, not wrong. */
const BARRETT_OVERFLOW_BITS = 6n

const LIMB_BITS = 120n

/** An `(index, length)` pair into the header. */
export interface Sequence {
  index: number
  length: number
}

export interface DkimPointers {
  dkimField: Sequence
  fromField: Sequence
  bodyHashIndex: number
  sdid: Sequence
  fromDomain: Sequence
  /** The `x=` value in seconds, or zero for a signature carrying no `x=`. */
  expiry: number
}

/** A witness the circuit would refuse, named before a proof pays for finding out. */
export class DkimWitnessRefused extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = "DkimWitnessRefused"
  }
}

const refuse = (reason: string): never => {
  throw new DkimWitnessRefused(reason)
}

/**
 * Where the circuit looks inside the preimage.
 *
 * Relaxed header canonicalisation only, which is also all `invoice_dkim` verifies: the field names
 * are matched lowercase, and `simple` preserves the sender's casing.
 */
export function dkimPointers(header: string): DkimPointers {
  if (header.length > HEADER_MAX_LEN) {
    refuse(`signed header is ${header.length} bytes, over the circuit's ${HEADER_MAX_LEN}`)
  }

  // RFC 6376 appends the signature's own field last, and the circuit pins it to the end of the
  // preimage so a second DKIM-Signature named in `h=` cannot be read as this one.
  const dkimStart = header.lastIndexOf("dkim-signature:")
  if (dkimStart < 0) refuse("no lowercase dkim-signature field: the header canon is not relaxed")
  const dkimField = { index: dkimStart, length: header.length - dkimStart }
  if (dkimField.length > DKIM_FIELD_MAX_LEN) {
    refuse(`DKIM-Signature field is ${dkimField.length} bytes, over the circuit's ${DKIM_FIELD_MAX_LEN}`)
  }
  const field = header.slice(dkimField.index)

  const found = header.indexOf("\r\nfrom:")
  if (!header.startsWith("from:") && found < 0) {
    refuse("h= does not cover From, so the signature binds no payee")
  }
  const fromStart = header.startsWith("from:") ? 0 : found + 2
  const fromEnd = header.indexOf("\r\n", fromStart)
  const fromField = {
    index: fromStart,
    length: (fromEnd < 0 ? header.length : fromEnd) - fromStart,
  }

  return {
    dkimField,
    fromField,
    bodyHashIndex: dkimField.index + bodyHashAt(field),
    sdid: tagValue(header, dkimField, "d"),
    fromDomain: fromDomainAt(header, fromField),
    expiry: expiryOf(field),
  }
}

/**
 * Offset of the base64 `bh=` value within the DKIM-Signature field.
 *
 * The vendored verifier reads the five bytes behind it and admits only `; bh=`, `: bh=` and
 * `e:bh=`, so a signer that wrote `;bh=` with no space has no witness here. Refusing by name beats
 * an assertion thirty seconds into a proof.
 */
function bodyHashAt(field: string): number {
  const found = field.match(/(?:; bh=|: bh=|e:bh=)/)
  if (!found) refuse("the signed DKIM-Signature field carries no `; bh=` the circuit can read")
  const at = found!.index! + found![0].length
  if (field[at + BODY_HASH_BASE64_LENGTH] !== ";") {
    refuse("bh= is not 44 base64 characters ending at a tag boundary")
  }
  return at
}

/**
 * A tag's value inside the DKIM-Signature field.
 *
 * The value must be contiguous: relaxed canonicalisation joins a folded field with a space, and a
 * value split across a continuation has no byte range to point at.
 */
function tagValue(header: string, field: Sequence, tag: string): Sequence {
  const text = header.slice(field.index, field.index + field.length)
  const found = text.match(new RegExp(`(?:^|[;\\s])${tag}=([^;\\s]*)`, "i"))
  if (!found || found[1] === "") refuse(`${tag}= tag is absent or folded in the signed field`)
  const value = found![1]!
  if (value.length > DOMAIN_MAX_LEN) {
    refuse(`${tag}= is ${value.length} bytes, over the circuit's ${DOMAIN_MAX_LEN}`)
  }
  return {
    index: field.index + found!.index! + found![0].length - value.length,
    length: value.length,
  }
}

/** The domain after the '@' of the From address. The circuit demands exactly one address here. */
function fromDomainAt(header: string, field: Sequence): Sequence {
  const text = header.slice(field.index, field.index + field.length)
  const at = text.indexOf("@")
  if (at < 0) refuse("the signed From field carries no address")
  if (text.indexOf("@", at + 1) >= 0) refuse("the signed From field carries more than one address")
  const close = text.indexOf(">", at)
  const length = (close < 0 ? text.length : close) - at - 1
  if (length === 0 || length > DOMAIN_MAX_LEN) refuse("From domain length is outside the circuit's")
  return { index: field.index + at + 1, length }
}

function expiryOf(field: string): number {
  const found = field.match(/(?:^|[;\s])x=([^;\s]*)/i)
  if (!found) return 0
  if (!/^[0-9]+$/.test(found[1]!)) refuse("x= tag is not a decimal")
  const seconds = Number(found[1])
  if (!Number.isSafeInteger(seconds)) refuse("x= tag is not a timestamp")
  return seconds
}

/** The header packed 31 bytes to a field, big-endian, zero past its length. */
export function packHeader(header: string): bigint[] {
  const out: bigint[] = []
  for (let f = 0; f < HEADER_FIELDS; f++) {
    let packed = 0n
    for (let k = 0; k < HEADER_PACK_BYTES; k++) {
      const at = f * HEADER_PACK_BYTES + k
      const byte = at < Math.min(header.length, HEADER_MAX_LEN) ? header.charCodeAt(at) : 0
      if (byte > 0xff) refuse(`the preimage is not bytes: char ${byte} at ${at}`)
      packed = packed * 256n + BigInt(byte)
    }
    out.push(packed)
  }
  return out
}

/** A big integer as the circuit's `[Field; limbs]`: 120-bit limbs, little-endian. */
export function toLimbs(value: bigint, limbs: number = KEY_LIMBS_2048): bigint[] {
  const mask = (1n << LIMB_BITS) - 1n
  if (value >> (LIMB_BITS * BigInt(limbs)) !== 0n) {
    refuse(`value exceeds ${limbs} limbs of ${LIMB_BITS} bits`)
  }
  return Array.from({ length: limbs }, (_, i) => (value >> (LIMB_BITS * BigInt(i))) & mask)
}

export const barrettReduction = (modulus: bigint, bits: RsaBits = 2048): bigint =>
  (1n << (2n * BigInt(bits) + BARRETT_OVERFLOW_BITS)) / modulus

const bitLength = (value: bigint): number => (value === 0n ? 0 : value.toString(2).length)

const bytesToBigInt = (bytes: Uint8Array): bigint =>
  bytes.length === 0
    ? 0n
    : BigInt(`0x${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`)

/**
 * The modulus of a DKIM key record's `p=`, which publishes it as SPKI DER.
 *
 * Through WebCrypto rather than a DER walk, so the extension, a service worker and Node all read
 * the key the same way and none of them carries a parser of its own. `widths` narrows the set for a
 * circuit that takes fewer.
 */
export async function modulusOf(
  spki: Uint8Array,
  widths: readonly RsaBits[] = SUPPORTED_RSA_BITS,
): Promise<bigint> {
  const bytes =
    spki.byteOffset === 0 && spki.byteLength === spki.buffer.byteLength ? spki : spki.slice()
  let key: CryptoKey
  try {
    key = await crypto.subtle.importKey(
      "spki",
      bytes,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      true,
      ["verify"],
    )
  } catch (error) {
    return refuse(`p= is not a usable RSA key: ${String(error)}`)
  }
  const jwk = (await crypto.subtle.exportKey("jwk", key)) as { n?: string }
  if (jwk.n === undefined) refuse("the published key carries no RSA modulus")
  const modulus = bytesToBigInt(base64UrlBytes(jwk.n!))
  const bits = bitLength(modulus)
  if (!widths.some((width) => width === bits)) {
    refuse(`the sender's key is ${bits}-bit RSA; the escrow verifies ${widths.join("- and ")}-bit keys`)
  }
  return modulus
}

function base64UrlBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/")
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4))
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}

/**
 * The flat witness `PaylinkEmail::deposit_with_invoice` takes.
 *
 * `preimage` is what `verifyMessage` reports for the signature that decided its verdict, so the
 * bytes here are the ones a real RSA verification already passed over.
 */
export async function dkimWitnessFields(preimage: SignedPreimage): Promise<string[]> {
  const pointers = dkimPointers(preimage.header)
  const modulus = await modulusOf(preimage.publicKey)
  const bits = rsaWidth(bitLength(modulus))!
  const limbs = KEY_LIMBS[bits]

  const flat = new Array<bigint>(DKIM_WITNESS_FIELDS).fill(0n)
  packHeader(preimage.header).forEach((value, i) => (flat[i] = value))
  flat[HEADER_LEN_AT] = BigInt(preimage.header.length)
  const limbsAt = (at: number, value: bigint) =>
    toLimbs(value, limbs).forEach((v, i) => (flat[at + i] = v))
  limbsAt(SIGNATURE_AT, bytesToBigInt(preimage.signature))
  limbsAt(MODULUS_AT, modulus)
  limbsAt(REDC_AT, barrettReduction(modulus, bits))

  const put = (at: number, seq: Sequence) => {
    flat[at] = BigInt(seq.index)
    flat[at + 1] = BigInt(seq.length)
  }
  put(DKIM_FIELD_AT, pointers.dkimField)
  put(FROM_FIELD_AT, pointers.fromField)
  flat[BODY_HASH_INDEX_AT] = BigInt(pointers.bodyHashIndex)
  put(SDID_AT, pointers.sdid)
  put(FROM_DOMAIN_AT, pointers.fromDomain)
  flat[EXPIRY_AT] = BigInt(pointers.expiry)

  return flat.map((value) => toField(value))
}

/** `invoice_dkim::DKIM_KEY_SEPARATOR`: "dkim/key" packed little-endian. */
const DKIM_KEY_SEPARATOR = 0x79656b2f6d696b64n

/**
 * `invoice_dkim::dkim_key_hash`: the proof-tier registry's entry for a DKIM key, bound to the `d=`
 * whose DNS record published it. What the operator admits with `set_dkim_key`, and what an invoice
 * deposit's `signer_key_hash` must be. `modulus` and `redc` are the key's limbs as the circuit takes
 * them.
 */
export function dkimKeyHash(
  signingDomain: string,
  modulus: readonly bigint[],
  redc: readonly bigint[],
): bigint {
  return poseidon2Hash([DKIM_KEY_SEPARATOR, payeeDomainHash(signingDomain), ...modulus, ...redc])
}

/** `dkimKeyHash` for a published modulus, over the limbs of its own width: what an operator admits. */
export function dkimKeyHashOf(signingDomain: string, modulus: bigint): bigint {
  const bits = rsaWidth(bitLength(modulus))
  if (bits === null) refuse(`a ${bitLength(modulus)}-bit key has no registry entry`)
  const limbs = KEY_LIMBS[bits!]
  return dkimKeyHash(
    signingDomain,
    toLimbs(modulus, limbs),
    toLimbs(barrettReduction(modulus, bits!), limbs),
  )
}
