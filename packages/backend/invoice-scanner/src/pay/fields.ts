/**
 * Field-element plumbing under every payment hash.
 *
 * A string becomes fields the way the shipped zkJWT claim path packs one: little-endian, 31 bytes
 * to a field, and a field count fixed by a declared maximum length rather than by the value. The
 * fixed count is the point — a circuit's array width is a constant, so the service and the circuit
 * pack the same bytes into the same slots or they disagree silently.
 *
 * poseidon2 over BN254 is the hash, matching the circuits.
 */

import { poseidon2Hash } from "@zkpassport/poseidon2"

/** BN254 scalar field modulus. Everything here is a residue mod this. */
export const FIELD_MODULUS =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n

/** 31 keeps a packed field below the modulus for any byte content. */
export const BYTES_PER_FIELD = 31

/** A field element on the wire: 0x-prefixed, 32 bytes, zero-padded. Never a bare bigint in JSON. */
export type FieldHex = `0x${string}`

const FIELD_HEX = /^0x[0-9a-f]{64}$/

/** How many fields a `maxLen`-byte string occupies. Read it to keep a circuit's array width honest. */
export function fieldCount(maxLen: number): number {
  return Math.ceil(maxLen / BYTES_PER_FIELD)
}

export function toFieldHex(value: bigint): FieldHex {
  if (value < 0n || value >= FIELD_MODULUS) {
    throw new RangeError(`not a BN254 field element: ${value}`)
  }
  return `0x${value.toString(16).padStart(64, "0")}`
}

export function fromFieldHex(value: string): bigint {
  if (!FIELD_HEX.test(value)) {
    throw new TypeError(`expected a 32-byte lowercase hex field, got ${JSON.stringify(value)}`)
  }
  const parsed = BigInt(value)
  if (parsed >= FIELD_MODULUS) throw new RangeError(`field out of range: ${value}`)
  return parsed
}

export function packLeBytesIntoFields(bytes: Uint8Array, maxLen: number): bigint[] {
  if (bytes.length > maxLen)
    throw new RangeError(`${bytes.length} bytes exceeds the ${maxLen} limit`)

  const fields: bigint[] = []
  for (let i = 0; i < fieldCount(maxLen); i++) {
    let value = 0n
    let offset = 1n
    for (let j = 0; j < BYTES_PER_FIELD; j++) {
      const index = i * BYTES_PER_FIELD + j
      if (index < bytes.length) value += BigInt(bytes[index]!) * offset
      offset *= 256n
    }
    fields.push(value)
  }
  return fields
}

/** UTF-8, bounded. A value over the bound throws rather than truncating into a different value. */
export function packString(value: string, maxLen: number, label: string): bigint[] {
  const bytes = new TextEncoder().encode(value)
  if (bytes.length > maxLen) {
    throw new RangeError(`${label} is ${bytes.length} bytes, over the ${maxLen} limit`)
  }
  return packLeBytesIntoFields(bytes, maxLen)
}

/**
 * `packString` plus the byte length, for any hash whose inputs must be distinguishable.
 *
 * Zero-padding to a fixed field count makes a value and its NUL-padded twin pack identically, so a
 * hash over the padded fields alone is openable by more than one string. Length-prefixing removes
 * that: the commitment binds one value, not a family of them.
 *
 * `packString` stays unprefixed because `claimantEmailHash` must reproduce the sdk's hash of the
 * same address byte for byte. That one is constrained by a deployed circuit, not by us.
 */
export function packStringBound(value: string, maxLen: number, label: string): bigint[] {
  const bytes = new TextEncoder().encode(value)
  return [BigInt(bytes.length), ...packString(value, maxLen, label)]
}

export function poseidon2(fields: bigint[]): bigint {
  return poseidon2Hash(fields)
}

/**
 * An ASCII tag as one field, first input to every hash here. Two hashes over otherwise identical
 * fields differ because their tags do.
 */
export function domainSeparator(tag: string): bigint {
  return packString(tag, BYTES_PER_FIELD, `separator "${tag}"`)[0]!
}

/** Uniform over the field, by rejection. The one input a payer must keep to reopen a commitment. */
export function randomSalt(): FieldHex {
  const buffer = new Uint8Array(32)
  for (;;) {
    crypto.getRandomValues(buffer)
    buffer[0]! &= 0x3f
    let value = 0n
    for (const byte of buffer) value = (value << 8n) | BigInt(byte)
    if (value < FIELD_MODULUS) return toFieldHex(value)
  }
}
