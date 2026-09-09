/**
 * RSA values as the circuit reads them: 18 limbs of 120 bits, little-endian.
 *
 * The Barrett parameter is the trap. noir-bignum's overflow term moved from 4 bits to 6 between
 * v0.6.0 and v0.10.0, and a stale one does not make the modular multiply wrong — it makes it
 * UNSATISFIABLE, surfacing as a Brillig solve failure deep inside the bignum internals that reads
 * like a toolchain bug. This repo is on v0.10.0, so the term is 6.
 */

import { createPublicKey, type KeyObject } from "node:crypto"

import { KEY_LIMBS_2048 } from "./circuit.js"

const LIMB_BITS = 120n
const MODULUS_BITS = 2048n

/** noir-bignum v0.10.0's BARRETT_REDUCTION_OVERFLOW_BITS. */
export const BARRETT_OVERFLOW_BITS = 6n

/** A field element on the wire: 0x-prefixed lowercase hex, no padding. */
export type LimbHex = `0x${string}`

export function toLimbs(value: bigint): LimbHex[] {
  if (value < 0n) throw new RangeError("negative value has no limb representation")
  const mask = (1n << LIMB_BITS) - 1n
  const limbs = Array.from(
    { length: KEY_LIMBS_2048 },
    (_, i): LimbHex => `0x${((value >> (LIMB_BITS * BigInt(i))) & mask).toString(16)}`,
  )
  if (value >> (LIMB_BITS * BigInt(KEY_LIMBS_2048)) !== 0n) {
    throw new RangeError(`value exceeds ${KEY_LIMBS_2048} limbs of ${LIMB_BITS} bits`)
  }
  return limbs
}

export const barrettReduction = (modulus: bigint): bigint =>
  (1n << (2n * MODULUS_BITS + BARRETT_OVERFLOW_BITS)) / modulus

export interface RsaPublicKey {
  modulus: bigint
  exponent: bigint
  /** PEM, so the same key object can be handed straight to node's verifier. */
  pem: string
}

/** The DKIM `p=` tag is base64 SPKI DER. Anything that is not a 2048-bit RSA key is refused. */
export function parseDkimPublicKey(base64Spki: string): RsaPublicKey {
  const pem = `-----BEGIN PUBLIC KEY-----\n${base64Spki
    .replace(/(.{64})/g, "$1\n")
    .trimEnd()}\n-----END PUBLIC KEY-----\n`
  let key: KeyObject
  try {
    key = createPublicKey({ key: pem })
  } catch {
    throw new Error("published DKIM key is not a readable SPKI public key")
  }
  if (key.asymmetricKeyType !== "rsa") throw new Error("published DKIM key is not RSA")

  const jwk = key.export({ format: "jwk" }) as { n?: string; e?: string }
  if (!jwk.n || !jwk.e) throw new Error("published DKIM key carries no RSA modulus")
  const modulus = BigInt(`0x${Buffer.from(jwk.n, "base64url").toString("hex")}`)
  if (modulus >> MODULUS_BITS !== 0n || modulus >> (MODULUS_BITS - 1n) === 0n) {
    throw new Error("the circuit binds 2048-bit RSA keys only")
  }
  return {
    modulus,
    exponent: BigInt(`0x${Buffer.from(jwk.e, "base64url").toString("hex")}`),
    pem,
  }
}

/** The signature as the circuit's `[Field; 18]`. */
export const signatureLimbs = (signature: Buffer): LimbHex[] =>
  toLimbs(signature.length === 0 ? 0n : BigInt(`0x${signature.toString("hex")}`))
