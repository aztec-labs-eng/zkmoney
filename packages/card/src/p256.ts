// P-256 keys and signatures for the card auth key and the arguments of the card contracts.
// Runs in the browser and in node. The digests that the contracts check match `packages/chain` of the card repo.
import { p256 } from "@noble/curves/p256"
import { sha256 } from "@noble/hashes/sha256"

export type P256PublicKey = { x: Uint8Array; y: Uint8Array }

/** The order of the P-256 group. */
export const P256_ORDER = p256.CURVE.n

export const COSIG_WITHDRAW = 1n
export const COSIG_ADD_CARD = 2n
export const COSIG_BIND = 3n

export function bytesToBig(bytes: Uint8Array): bigint {
  let out = 0n
  for (const b of bytes) out = (out << 8n) | BigInt(b)
  return out
}

/** Big-endian bytes of `value`, padded to `length`. Throws when the value does not fit. */
export function be(value: bigint, length: number): Uint8Array {
  if (value < 0n || value >= 1n << BigInt(length * 8)) {
    throw new Error(`${value} does not fit in ${length} bytes`)
  }
  const out = new Uint8Array(length)
  let rest = value
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(rest & 0xffn)
    rest >>= 8n
  }
  return out
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}

export function fromHex(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/i, "")
  if (clean.length % 2 !== 0 || /[^0-9a-f]/i.test(clean)) throw new Error("not a hex string")
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return out
}

export function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

/** The digest of a co-signature or a card binding: `domain, vault, value, nonce, expiry`. */
export function cosigDigest(
  domain: bigint,
  vault: bigint,
  value: bigint,
  nonce: bigint,
  expiry: bigint,
): Uint8Array {
  return sha256(concat(be(domain, 32), be(vault, 32), be(value, 32), be(nonce, 32), be(expiry, 8)))
}

/** A P-256 key pair that signs 32-byte digests. */
export class P256Signer {
  readonly publicKey: P256PublicKey

  /** `scalar` is in `[1, n - 1]`. */
  constructor(private readonly scalar: bigint) {
    if (scalar < 1n || scalar >= P256_ORDER) throw new Error("P-256 scalar out of range")
    const point = p256.ProjectivePoint.BASE.multiply(scalar).toAffine()
    this.publicKey = { x: be(point.x, 32), y: be(point.y, 32) }
  }

  /** Signs the digest itself, with no second hash. Returns `r || s`, 64 bytes, with a low `s`. */
  signDigest(digest: Uint8Array): Uint8Array {
    if (digest.length !== 32) throw new Error("A digest has 32 bytes")
    return p256.sign(digest, be(this.scalar, 32), { lowS: true, prehash: false }).toCompactRawBytes()
  }
}

/** Checks a signature over a digest. */
export function verifyDigest(
  key: P256PublicKey,
  digest: Uint8Array,
  sig: Uint8Array,
): boolean {
  const pub = concat(Uint8Array.of(4), key.x, key.y)
  return p256.verify(sig, digest, pub, { lowS: false, prehash: false })
}

/** The contract argument of a public key. */
export const keyArg = (k: P256PublicKey) => ({ x: [...k.x], y: [...k.y] })
export const sigArg = (s: Uint8Array) => [...s]

export function keyFromHex(key: { x: string; y: string }): P256PublicKey {
  return { x: fromHex(key.x), y: fromHex(key.y) }
}

export function keyToHex(key: P256PublicKey): { x: string; y: string } {
  return { x: `0x${toHex(key.x)}`, y: `0x${toHex(key.y)}` }
}
