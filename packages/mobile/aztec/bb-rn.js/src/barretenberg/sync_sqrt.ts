/**
 * Pure-JS sync field sqrt for the BarretenbergSync shim — no RN imports, unit-testable in Node.
 *
 * Fr root choice usually differs from native bb's by sign. Grumpkin point decompression
 * canonicalizes before applying the sign bit, so it is invisible there; a caller using a raw Fr root
 * must not expect byte parity with the native or WASM backends. bb-rn-tester's sync-shim tests
 * compare Fr up to sign, Fq exactly.
 */
// BN254 field moduli. Fr (the scalar field) doubles as grumpkin's base field, so
// grumpkin point decompression — tagged-log sync's y-recovery — needs Fr sqrt.
export const BN254_FR_MODULUS = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
export const BN254_FQ_MODULUS = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  base %= mod;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod;
    base = (base * base) % mod;
    exp >>= 1n;
  }
  return result;
}

/** Tonelli-Shanks square root mod p; null if n is a non-residue. */
function sqrtMod(n: bigint, p: bigint): bigint | null {
  n %= p;
  if (n === 0n) return 0n;
  if (modPow(n, (p - 1n) >> 1n, p) !== 1n) return null;
  if (p % 4n === 3n) return modPow(n, (p + 1n) >> 2n, p);
  let s = 0n;
  let q = p - 1n;
  while ((q & 1n) === 0n) {
    q >>= 1n;
    s++;
  }
  let z = 2n;
  while (modPow(z, (p - 1n) >> 1n, p) !== p - 1n) z++;
  let m = s;
  let c = modPow(z, q, p);
  let t = modPow(n, q, p);
  let r = modPow(n, (q + 1n) >> 1n, p);
  while (t !== 1n) {
    let i = 0n;
    for (let t2 = t; t2 !== 1n; t2 = (t2 * t2) % p) i++;
    const b = modPow(c, 1n << (m - i - 1n), p);
    m = i;
    c = (b * b) % p;
    t = (t * c) % p;
    r = (r * b) % p;
  }
  return r;
}

function fieldToBigint(input: Uint8Array): bigint {
  return BigInt('0x' + (Buffer.from(input).toString('hex') || '0'));
}

function bigintToField(value: bigint): Uint8Array {
  return Buffer.from(value.toString(16).padStart(64, '0'), 'hex');
}

export function sqrtResponse(input: Uint8Array, modulus: bigint): { isSquareRoot: boolean; value: Uint8Array } {
  const root = sqrtMod(fieldToBigint(input), modulus);
  return root === null
    ? { isSquareRoot: false, value: new Uint8Array(32) }
    : { isSquareRoot: true, value: bigintToField(root) };
}
