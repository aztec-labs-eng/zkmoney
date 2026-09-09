/**
 * Ed25519 point decompression, and the limb form `bignum` takes.
 *
 * A PEM carries the compressed public key and a signature carries a compressed R, while the circuit
 * works in affine (x, y) over Fq. The x recovered here is a witness `assert_is_on_curve` re-checks,
 * so getting it wrong makes a proof fail and never makes one pass.
 *
 * It lives beside the vectors rather than inside the generator because the demo harness in
 * `packages/mail-extension/test/e2e` builds the same witness for a webhook it caught live, and two
 * copies of a curve would be two places for a sign bit to be wrong in.
 */

const P = (1n << 255n) - 19n
const modp = (a: bigint) => ((a % P) + P) % P
const powp = (b: bigint, e: bigint) => {
  let r = 1n
  let x = modp(b)
  let n = e
  while (n > 0n) {
    if (n & 1n) r = (r * x) % P
    x = (x * x) % P
    n >>= 1n
  }
  return r
}
const D = modp(-121665n * powp(121666n, P - 2n))
const SQRT_M1 = powp(2n, (P - 1n) / 4n)

export interface Affine {
  x: bigint
  y: bigint
}

export function decompress(bytes: Uint8Array): Affine {
  const le = Buffer.from(bytes)
  const sign = (le[31]! >> 7) & 1
  le[31] = le[31]! & 0x7f
  let y = 0n
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(le[i]!)

  const y2 = modp(y * y)
  const u = modp(y2 - 1n)
  const v = modp(modp(D * y2) + 1n)
  let x = modp(modp(u * powp(v, 3n)) * powp(modp(u * powp(v, 7n)), (P - 5n) / 8n))

  const vx2 = modp(v * modp(x * x))
  if (vx2 !== modp(u)) {
    if (vx2 === modp(-u)) x = modp(x * SQRT_M1)
    else throw new Error("public key is not a curve point")
  }
  if (x === 0n && sign === 1) throw new Error("x is zero with a set sign bit")
  if (Number(x & 1n) !== sign) x = modp(P - x)
  return { x, y }
}

/** bignum takes 120-bit limbs, least significant first. */
export function limbs(value: bigint): string[] {
  const mask = (1n << 120n) - 1n
  return [value & mask, (value >> 120n) & mask, (value >> 240n) & mask].map(
    (l) => `0x${l.toString(16)}`,
  )
}

/** The scalar half of a 64-byte Ed25519 signature, which is little-endian. */
export function scalarOf(signature: Uint8Array): bigint {
  let s = 0n
  for (let i = 63; i >= 32; i--) s = (s << 8n) | BigInt(signature[i]!)
  return s
}
