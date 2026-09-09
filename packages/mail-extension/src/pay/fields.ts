// POC-LOCAL COPY. `packLeBytesIntoFields` / `poseidon2HashPackedString` already exist in
// `@obsidion/sdk` (src/email/utils.ts) and are what the claim circuit is written against. This
// package cannot depend on the SDK yet, so the packing lives here instead. A drift between the two
// produces a commitment no proof can open and an escrow nobody can claim, so the real integration
// must delete this file and import the SDK helpers. See DESIGN.md.

import { poseidon2Hash } from "@zkpassport/poseidon2"

/** BN254 scalar field order. Every value crossing into a note or a circuit must be below it. */
export const FIELD_MODULUS =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n

/** Bytes a single field carries under the Noir packing convention. */
const BYTES_PER_FIELD = 31

export function assertField(value: bigint, label: string): bigint {
  if (typeof value !== "bigint") throw new TypeError(`${label} must be a bigint`)
  if (value < 0n || value >= FIELD_MODULUS) throw new RangeError(`${label} is outside the field`)
  return value
}

/**
 * Pack UTF-8 bytes little-endian into `ceil(maxLen / 31)` fields, zero padded.
 *
 * The field count is fixed by `maxLen` rather than by the input, because the circuit that opens
 * this hash has a fixed shape. Padding is what makes a short string and a long one hash under the
 * same layout, so a given string is only unambiguous within a role whose alphabet excludes NUL.
 */
export function packStringToFields(value: string, maxLen: number): bigint[] {
  const bytes = new TextEncoder().encode(value)
  if (bytes.length > maxLen) throw new RangeError(`value exceeds ${maxLen} bytes: ${value}`)
  return packBytesToFields(bytes, maxLen)
}

/** The same packing for bytes that are not text, which is what a raw public key is. */
export function packBytesToFields(bytes: Uint8Array, maxLen: number): bigint[] {
  if (bytes.length > maxLen) throw new RangeError(`value exceeds ${maxLen} bytes`)

  const fields: bigint[] = []
  for (let i = 0; i < Math.ceil(maxLen / BYTES_PER_FIELD); i++) {
    let field = 0n
    let offset = 1n
    for (let j = 0; j < BYTES_PER_FIELD; j++) {
      const byte = bytes[i * BYTES_PER_FIELD + j]
      if (byte !== undefined) field += BigInt(byte) * offset
      offset *= 256n
    }
    fields.push(field)
  }
  return fields
}

/**
 * `packBytesToFields` with the byte length in front, for a hash whose inputs must be
 * distinguishable. Zero-padding to a fixed field count makes a value and its NUL-padded twin pack
 * identically, so a hash over the padded fields alone is openable by more than one string.
 */
export function packStringBound(value: string, maxLen: number): bigint[] {
  return [BigInt(new TextEncoder().encode(value).length), ...packStringToFields(value, maxLen)]
}

/**
 * A domain-separation tag as one field. Tags are ASCII literals under 31 bytes so they stay a
 * single in-circuit constant.
 */
export function tag(literal: string): bigint {
  const [field, ...rest] = packStringToFields(literal, BYTES_PER_FIELD)
  if (rest.length > 0 || field === undefined) throw new RangeError(`tag too long: ${literal}`)
  return field
}

export function hashFields(inputs: bigint[]): bigint {
  return poseidon2Hash(inputs)
}

/** Uniform field element, rejection sampled so no residue class is favoured. */
export function randomField(): bigint {
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    let value = 0n
    for (const byte of bytes) value = (value << 8n) + BigInt(byte)
    if (value < FIELD_MODULUS) return value
  }
}

export function fieldToHex(value: bigint): string {
  return `0x${assertField(value, "field").toString(16).padStart(64, "0")}`
}
