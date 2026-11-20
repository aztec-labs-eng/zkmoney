import { expand_message_xmd } from "@noble/curves/abstract/hash-to-curve"
import type { Fp12, Fp2 } from "@noble/curves/abstract/tower"
import { bn254 } from "@noble/curves/bn254"
import { bytesToNumberBE, numberToBytesBE } from "@noble/curves/utils"
import { keccak_256 } from "@noble/hashes/sha3"
import { hexToBytes } from "@noble/hashes/utils"
import { headsFromSignature } from "./doublerGame.js"
import type { DrandBeacon, SettleWitness } from "./types.js"

/**
 * The arguments `settle` takes for a drand evmnet round, and a relay fetch that checks the round's
 * signature. A port of packages/contracts/doubler/ref (pairing_model.py, prover_toml.py): the
 * verifier checks ML * s == c^(6x + 2 + p - p^2 + p^3) (eprint 2024/640) over its own lines and
 * basis, so c must come from the same Miller loop value and the same choices.
 */

const { Fp, Fp2, Fp6, Fp12 } = bn254.fields
const P = Fp.ORDER

const DRAND_API = "https://api.drand.sh/v2/beacons/evmnet/rounds"
const DST = "BLS_SIG_BN254G1_XMD:KECCAK-256_SVDW_RO_NUL_"
const EVMNET_PK =
  "07e1d1d335df83fa98462005690372c643340060d205306a9aa8106b6bd0b3820557ec32c2ad488e4d4f6008f89a346f18492092ccc0d594610de2732c8b808f0095685ae3a85ba243747b1b2f426049010f6b73a0cf1d389351d5aaaa1047f6297d3a4f9749b33eb2d904c9d9ebf17224150ddd7abd7567a9bec6c74480ee0b"

/** SVDW constants for y^2 = x^3 + 3 with Z = 1. */
const SVDW_C1 = 4n
const SVDW_C2 = (P - 1n) / 2n
const SVDW_C3 = 0x16789af3a83522eb353c98fc6b36d713d5d8d1cc5dffffffan
const SVDW_C4 = 0x10216f7ba065e00de81ac1e7808072c9dd2b2385cd7b438469602eb24829a9bdn

const X = 4965661367192848881n
const LOOP_NAF = naf(6n * X + 2n)
const XI = Fp2.fromBigTuple([9n, 1n])

const ORDER = P ** 12n - 1n
const R_ORDER = bn254.fields.Fr.ORDER
const M = (6n * X + 2n + P - P ** 2n + P ** 3n) / (3n * R_ORDER)
/** The reference's ^(1/r mod h) then ^(1/m), as one exponent. */
const ROOT_EXP = (modInverse(R_ORDER, ORDER / R_ORDER) * modInverse(M, ORDER)) % ORDER
const EXP1 = ORDER / 3n
const EXP2 = (oddPart3(ORDER) + 1n) / 3n

export class DrandBeaconError extends Error {
  constructor(message: string, readonly round: bigint) {
    super(`drand round ${round}: ${message}`)
    this.name = "DrandBeaconError"
    Object.setPrototypeOf(this, DrandBeaconError.prototype)
  }
}

/** The settle witness for a beacon. Throws DrandBeaconError unless the verifier would accept it. */
export function computeSettleWitness(beacon: DrandBeacon): SettleWitness {
  const { round } = beacon
  const [sx, sy] = decodeSignature(beacon)
  const pairs = pairingInputs(round, sx, sy)
  const [c, sIdx] = residueWitness(round, millerLoop(pairs))
  const cInv = Fp12.inv(c)
  if (!residueHolds(pairs, c, cInv, sIdx)) throw new DrandBeaconError("bad signature", round)
  return { round, sigX: limbs(sx), sigY: limbs(sy), c: fp12Limbs(c), cInv: fp12Limbs(cInv), sIdx }
}

/** Fetches a round from the drand relay and returns it only if its signature verifies. */
export async function fetchBeacon(
  round: bigint,
  fetchFn: typeof fetch = fetch,
): Promise<DrandBeacon> {
  const res = await fetchFn(`${DRAND_API}/${round}`)
  if (!res.ok) throw new DrandBeaconError(`relay answered ${res.status}`, round)
  const body = (await res.json()) as { round?: unknown; signature?: unknown }
  if (body.round !== Number(round)) throw new DrandBeaconError("relay sent another round", round)
  if (typeof body.signature !== "string" || !/^[0-9a-f]{128}$/i.test(body.signature)) {
    throw new DrandBeaconError("malformed signature", round)
  }
  const beacon = { round, signature: hexToBytes(body.signature) }
  const [sx, sy] = decodeSignature(beacon)
  const [hx, hy] = hashRound(round)
  const gt = bn254.pairingBatch([
    { g1: bn254.G1.Point.fromAffine({ x: sx, y: Fp.neg(sy) }), g2: bn254.G2.Point.BASE },
    { g1: bn254.G1.Point.fromAffine({ x: hx, y: hy }), g2: bn254.G2.Point.fromAffine(publicKey()) },
  ])
  if (!Fp12.eql(gt, Fp12.ONE)) throw new DrandBeaconError("bad signature", round)
  return beacon
}

/** The verifier's checks on the signature: a canonical point on the curve, for a u64 round. */
function decodeSignature({ round, signature }: DrandBeacon): [bigint, bigint] {
  if (round < 1n || round >= 1n << 64n) throw new DrandBeaconError("round out of range", round)
  if (signature.length !== 64) throw new DrandBeaconError("signature is not 64 bytes", round)
  const x = bytesToNumberBE(signature.subarray(0, 32))
  const y = bytesToNumberBE(signature.subarray(32))
  if (x >= P || y >= P) throw new DrandBeaconError("signature not canonical", round)
  if (Fp.sqr(y) !== curveRhs(x)) throw new DrandBeaconError("signature not on curve", round)
  return [x, y]
}

function curveRhs(x: bigint): bigint {
  return Fp.add(Fp.pow(x, 3n), 3n)
}

function hashRound(round: bigint): [bigint, bigint] {
  const uniform = expand_message_xmd(keccak_256(numberToBytesBE(round, 8)), DST, 96, keccak_256)
  const p0 = mapToPoint(Fp.create(bytesToNumberBE(uniform.subarray(0, 48))))
  const p1 = mapToPoint(Fp.create(bytesToNumberBE(uniform.subarray(48))))
  const { x, y } = bn254.G1.Point.fromAffine(p0).add(bn254.G1.Point.fromAffine(p1)).toAffine()
  return [x, y]
}

function mapToPoint(u: bigint): { x: bigint; y: bigint } {
  const isSquare = (v: bigint) => Fp.pow(v, (P - 1n) / 2n) === 1n
  const uu = Fp.mul(Fp.sqr(u), SVDW_C1)
  const tv2 = Fp.add(1n, uu)
  const tv1 = Fp.sub(1n, uu)
  const tv3 = Fp.inv(Fp.mul(tv1, tv2))
  const tv5 = Fp.mul(Fp.mul(Fp.mul(u, tv1), tv3), SVDW_C3)
  const x1 = Fp.sub(SVDW_C2, tv5)
  const x2 = Fp.add(SVDW_C2, tv5)
  const tv8 = Fp.mul(Fp.sqr(tv2), tv3)
  const x3 = Fp.add(1n, Fp.mul(SVDW_C4, Fp.sqr(tv8)))
  const x = isSquare(curveRhs(x1)) ? x1 : isSquare(curveRhs(x2)) ? x2 : x3
  const y = Fp.sqrt(curveRhs(x))
  return { x, y: (u & 1n) === (y & 1n) ? y : Fp.neg(y) }
}

type Affine2 = { x: Fp2; y: Fp2 }
/** A Miller loop step and its line: a doubling, an addition of Q or -Q, or a final addition. */
type Line = { lam: Fp2; mu: Fp2 }
/** A Miller loop step with its line for each fixed G2 point: the generator and the public key. */
type Step = { kind: "dbl" | "addQ" | "addNegQ" | "fin"; g2: Line; pk: Line }
type G1Affine = { x: bigint; y: bigint }
/** The G1 sides of e(-sig, g2) * e(h, pk). */
type PairingInput = { sig: G1Affine; h: G1Affine }

let loopSteps: Step[] | undefined

function pairingInputs(round: bigint, sx: bigint, sy: bigint): PairingInput {
  const [hx, hy] = hashRound(round)
  return { sig: { x: sx, y: Fp.neg(sy) }, h: { x: hx, y: hy } }
}

function publicKey(): Affine2 {
  const word = (i: number) => BigInt(`0x${EVMNET_PK.slice(64 * i, 64 * (i + 1))}`)
  return { x: Fp2.fromBigTuple([word(1), word(0)]), y: Fp2.fromBigTuple([word(3), word(2)]) }
}

/** The optimal ate loop's steps. Each line is 1 - lam (xP/yP) w + (mu/yP) w^3 at P. */
function steps(): Step[] {
  if (loopSteps) return loopSteps
  const g2 = lineWalker(bn254.G2.Point.BASE.toAffine())
  const pk = lineWalker(publicKey())
  const out: Step[] = []
  const push = (kind: Step["kind"], addend?: (q: Affine2) => Affine2) =>
    out.push({ kind, g2: g2(addend), pk: pk(addend) })
  for (const d of LOOP_NAF.slice(1)) {
    push("dbl")
    if (d === 1) push("addQ", (q) => q)
    if (d === -1) push("addNegQ", negate)
  }
  push("fin", twistFrobenius)
  push("fin", (q) => negate(twistFrobenius(twistFrobenius(q))))
  loopSteps = out
  return out
}

/** Moves T, starting at Q, to T + addend(Q), or to 2T without one, and returns the line used. */
function lineWalker(q: Affine2): (addend?: (q: Affine2) => Affine2) => Line {
  let t = q
  return (addend) => {
    const a = addend?.(q) ?? t
    const lam = Fp2.eql(t.x, a.x)
      ? Fp2.div(Fp2.mul(Fp2.sqr(t.x), 3n), Fp2.mul(t.y, 2n))
      : Fp2.div(Fp2.sub(a.y, t.y), Fp2.sub(a.x, t.x))
    const line = { lam, mu: Fp2.sub(Fp2.mul(lam, t.x), t.y) }
    const x = Fp2.sub(Fp2.sub(Fp2.sqr(lam), t.x), a.x)
    t = { x, y: Fp2.sub(Fp2.mul(lam, Fp2.sub(t.x, x)), t.y) }
    return line
  }
}

function negate({ x, y }: Affine2): Affine2 {
  return { x, y: Fp2.neg(y) }
}

function twistFrobenius({ x, y }: Affine2): Affine2 {
  return {
    x: Fp2.mul(Fp2.frobeniusMap(x, 1), Fp2.pow(XI, (P - 1n) / 3n)),
    y: Fp2.mul(Fp2.frobeniusMap(y, 1), Fp2.pow(XI, (P - 1n) / 2n)),
  }
}

/** The multi Miller loop, with the residue witness folded into its addition steps when given. */
function millerLoop({ sig, h }: PairingInput, witness?: { c: Fp12; cInv: Fp12 }): Fp12 {
  const at = ({ x, y }: G1Affine) => {
    const iy = Fp.inv(y)
    return { xo: Fp.mul(x, iy), iy }
  }
  const [atSig, atH] = [at(sig), at(h)]
  const mulLine = (f: Fp12, { lam, mu }: Line, { xo, iy }: { xo: bigint; iy: bigint }) =>
    Fp12.mul034(f, Fp2.ONE, Fp2.neg(Fp2.mul(lam, xo)), Fp2.mul(mu, iy))
  let f = witness?.cInv ?? Fp12.ONE
  for (const { kind, g2, pk } of steps()) {
    if (kind === "dbl") f = Fp12.sqr(f)
    f = mulLine(mulLine(f, g2, atSig), pk, atH)
    if (witness && kind === "addQ") f = Fp12.mul(f, witness.cInv)
    if (witness && kind === "addNegQ") f = Fp12.mul(f, witness.c)
  }
  return f
}

let root27Value: Fp12 | undefined

/** w^((p^12 - 1) / 27), the verifier's fixed 27th root of unity. */
function root27(): Fp12 {
  root27Value ??= Fp12.pow({ c0: Fp6.ZERO, c1: Fp6.ONE }, ORDER / 27n)
  return root27Value
}

/**
 * c and s_idx with f * s == c^lambda: s is the first of 1, root27, root27^2 that makes f * s a
 * cube, and c is the cube root the reference's search lands on. root27 has order 27, so its powers
 * reduce mod 27.
 */
function residueWitness(round: bigint, f: Fp12): [Fp12, number] {
  const r27 = root27()
  const fCube = Fp12.pow(f, EXP1)
  const sIdx = Fp12.eql(fCube, Fp12.ONE)
    ? 0
    : Fp12.eql(Fp12.mul(fCube, Fp12.pow(r27, EXP1 % 27n)), Fp12.ONE)
    ? 1
    : 2
  const w = Fp12.pow(sIdx === 0 ? f : Fp12.mul(f, Fp12.pow(r27, BigInt(sIdx))), ROOT_EXP)
  const wInv = Fp12.inv(w)
  const shift = Fp12.pow(r27, EXP2 % 27n)
  let x = Fp12.pow(w, EXP2)
  for (let i = 0; i < 27; i++) {
    if (Fp12.eql(Fp12.mul(Fp12.mul(Fp12.sqr(x), x), wInv), Fp12.ONE)) return [x, sIdx]
    x = Fp12.mul(x, shift)
  }
  throw new DrandBeaconError("bad signature", round)
}

function residueHolds(pairs: PairingInput, c: Fp12, cInv: Fp12, sIdx: number): boolean {
  const s = Fp12.pow(root27(), BigInt(sIdx))
  const lhs = Fp12.mul(Fp12.mul(millerLoop(pairs, { c, cInv }), s), Fp12.frobeniusMap(c, 2))
  return Fp12.eql(lhs, Fp12.mul(Fp12.frobeniusMap(c, 1), Fp12.frobeniusMap(c, 3)))
}

/** Coefficients of w^0..w^5 in Fp2[w]/(w^6 - xi), the verifier's basis. noble's v is w^2. */
function toWBasis({ c0, c1 }: Fp12): Fp2[] {
  return [c0.c0, c1.c0, c0.c1, c1.c1, c0.c2, c1.c2]
}

/** noir-bignum's 120-bit limbs, least significant first. */
function limbs(x: bigint): [bigint, bigint, bigint] {
  const mask = (1n << 120n) - 1n
  return [x & mask, (x >> 120n) & mask, x >> 240n]
}

function fp12Limbs(a: Fp12): bigint[][][] {
  return toWBasis(a).map(({ c0, c1 }) => [limbs(c0), limbs(c1)])
}

function naf(n: bigint): number[] {
  const digits: number[] = []
  while (n > 0n) {
    const d = n & 1n ? 2n - (n % 4n) : 0n
    digits.push(Number(d))
    n = (n - d) / 2n
  }
  return digits.reverse()
}

function oddPart3(n: bigint): bigint {
  while (n % 3n === 0n) n /= 3n
  return n
}

function modInverse(a: bigint, m: bigint): bigint {
  let [r0, r1, s0, s1] = [a % m, m, 1n, 0n]
  while (r1 !== 0n) {
    const q = r0 / r1
    ;[r0, r1, s0, s1] = [r1, r0 - q * r1, s1, s0 - q * s1]
  }
  return ((s0 % m) + m) % m
}

/**
 * The side round `round` lands a flip on, read off its beacon before any settle: `fetchBeacon` checks the signature
 * against drand's key, and the side is the contract's own rule. It skips the settle witness, which costs several
 * times the check. Throws until the round is published.
 */
export async function revealRound(round: bigint, fetchFn: typeof fetch = fetch): Promise<boolean> {
  const [sx, sy] = decodeSignature(await fetchBeacon(round, fetchFn))
  return headsFromSignature(limbs(sx), limbs(sy))
}
