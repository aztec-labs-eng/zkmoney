/**
 * The sender's domain printed in the document, as the circuits bind it.
 *
 * `invoice_leaf_lib::sender`: the prover points a leaf at an '@' it owns, the leaf reads the domain
 * after it off its own sealed window and publishes `invoice_dkim::payee_field` over it, and the
 * escrow holds the whole body's value to the DKIM From domain. This side finds the pointer and
 * mirrors the hash, so a body that names no sender is refused before a proof is spent.
 */

import { binaryToBytes, extractFromDomain, parseMessage } from "@obsidion/mail-core"
import { poseidon2Hash } from "@zkpassport/poseidon2"

import { HALO_BACK } from "./constants"

/** `invoice_dkim::DOMAIN_MAX_LEN`. */
export const DOMAIN_MAX_LEN = 64

/** `invoice_dkim::PAYEE_SEPARATOR`: "eip/payee" packed little-endian. */
const PAYEE_SEPARATOR = 0x65657961702f706965n
const PACK_BYTES = 31
const AT = 0x40

/** Window index of an '@' and the length of the domain after it. */
export interface SenderPointer {
  at: number
  len: number
}

/** The pointer a leaf that names no sender carries. */
export const NO_SENDER: SenderPointer = { at: 0, len: 0 }

const lower = (c: number): number => (c >= 65 && c <= 90 ? c + 32 : c)

/** `invoice_dkim::is_domain_byte`: lowercase letters, digits, '-' and '.'. */
export const isDomainByte = (c: number): boolean =>
  (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45 || c === 46

/**
 * `invoice_dkim::payee_field`: `H("eip/payee", len, domain)`, the domain lowercased and packed
 * little-endian 31 bytes to a field over `DOMAIN_MAX_LEN`. The escrow note's lock for an invoice
 * escrow, and what a leaf publishes for a domain it found printed.
 */
export function payeeDomainHash(domain: string): bigint {
  const bytes = Array.from(domain.toLowerCase(), (c) => c.charCodeAt(0))
  if (bytes.length === 0 || bytes.length > DOMAIN_MAX_LEN) {
    throw new Error(`domain is ${bytes.length} bytes; the circuit binds 1 to ${DOMAIN_MAX_LEN}`)
  }
  if (!bytes.every(isDomainByte)) throw new Error(`not a domain: ${domain}`)
  const packed: bigint[] = []
  for (let f = 0; f * PACK_BYTES < DOMAIN_MAX_LEN; f++) {
    let value = 0n
    let weight = 1n
    for (let k = 0; k < PACK_BYTES; k++) {
      const at = f * PACK_BYTES + k
      if (at < DOMAIN_MAX_LEN) value += BigInt(bytes[at] ?? 0) * weight
      weight *= 256n
    }
    packed.push(value)
  }
  return poseidon2Hash([PAYEE_SEPARATOR, BigInt(bytes.length), ...packed])
}

/**
 * Where `@domain` is printed in a leaf's window, under the circuit's rules: the '@' at an owned
 * index in `[HALO_BACK, owned)`, the domain after it byte for byte once lowercased, and the byte
 * after the domain not one a domain may hold. Null when the window prints none.
 */
export function findSender(
  window: Uint8Array,
  owned: number,
  domain: string,
): SenderPointer | null {
  const want = Array.from(domain.toLowerCase(), (c) => c.charCodeAt(0))
  if (want.length === 0 || want.length > DOMAIN_MAX_LEN || !want.every(isDomainByte)) return null
  const byte = (i: number): number => window[i] ?? 0
  for (let at = HALO_BACK; at < owned; at++) {
    if (byte(at) !== AT) continue
    let same = true
    for (let i = 0; same && i < want.length; i++) same = lower(byte(at + 1 + i)) === want[i]
    if (same && !isDomainByte(lower(byte(at + 1 + want.length)))) return { at, len: want.length }
  }
  return null
}

/**
 * The From domain the escrow will bind, read off the delivered header block the way the verifier
 * reads it. Null when the From header names no single domain, which the DKIM check refuses too.
 */
export function senderDomainOf(headers: string): string | null {
  const parsed = parseMessage(binaryToBytes(headers))
  const from = extractFromDomain(parsed.headers)
  return from.ok ? from.domain : null
}
