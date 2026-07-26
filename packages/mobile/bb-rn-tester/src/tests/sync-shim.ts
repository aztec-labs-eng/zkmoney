import type { BarretenbergApiNative } from "@aztec/bb.js"
import { BarretenbergSync } from "@aztec/bb.js"
import type { TestResult } from "./types"

/**
 * Differential coverage for the BarretenbergSync sqrt shim against native bb. Upstream v4
 * foundation reaches sqrt through the sync api, which JSI cannot back, so bb-rn.js answers it in
 * JS, and the v4 exit's note discovery depends on that answer.
 *
 * Fr roots are compared up to sign: the two implementations pick opposite roots for most inputs
 * (see sync_sqrt.ts for why that is safe). Fq roots agree exactly.
 */

const FR_MODULUS = 21888242871839275222246405745257275088548364400416034343698204186575808495617n
const FQ_MODULUS = 21888242871839275222246405745257275088696311157297823662689037894645226208583n

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n
  let b = base % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod
    b = (b * b) % mod
    e >>= 1n
  }
  return result
}

/** Euler's criterion. Sanity check only: it shares a modPow shape with the code under test. */
const eulerHasRoot = (n: bigint, p: bigint) =>
  n % p === 0n || modPow(n % p, (p - 1n) / 2n, p) === 1n

/** Both roots of a pair collapse to this, which is what grumpkin fromXAndSign keys off. */
const canonical = (v: bigint, p: bigint) => (v <= (p - 1n) / 2n ? v : p - v)

function toField(value: bigint): Uint8Array {
  if (value < 0n || value >= 1n << 256n) {
    throw new Error(`sync-shim: input ${value} does not fit a 32-byte field`)
  }
  const buf = new Uint8Array(32)
  let v = value
  for (let i = 31; i >= 0; i--) {
    buf[i] = Number(v & 0xffn)
    v >>= 8n
  }
  return buf
}

function toBigInt(buf: Uint8Array): bigint {
  let v = 0n
  for (const byte of buf) v = (v << 8n) | BigInt(byte)
  return v
}

const isZeroed = (buf: Uint8Array) => buf.every((b) => b === 0)

/** y^2 = x^3 - 17: the value grumpkin YFromX actually takes the root of. */
function grumpkinYSquared(x: bigint): bigint {
  return ((((x * x) % FR_MODULUS) * x) % FR_MODULUS - 17n + FR_MODULUS) % FR_MODULUS
}

// [label, input, hasRoot]. Residue status is hard-coded rather than derived, so a shared
// modular-arithmetic mistake cannot make the expectation agree with a wrong answer. 0 hits
// sync_sqrt's dedicated zero branch; the ysq_* inputs are the real grumpkin shape.
const FR_INPUTS: [string, bigint, boolean][] = [
  ["of_0", 0n, true],
  ["of_4", 4n, true],
  ["of_9", 9n, true],
  ["of_2", 2n, true],
  ["of_5_nonresidue", 5n, false],
  ["ysq_x1", grumpkinYSquared(1n), true],
  ["ysq_x2", grumpkinYSquared(2n), true],
  ["ysq_x3", grumpkinYSquared(3n), false],
  ["ysq_x7", grumpkinYSquared(7n), false],
]

const FQ_INPUTS: [string, bigint, boolean][] = [
  ["of_0", 0n, true],
  ["of_4", 4n, true],
  ["of_2", 2n, true],
  ["of_3_nonresidue", 3n, false],
]

export async function runSyncShimTests(api: BarretenbergApiNative): Promise<TestResult[]> {
  const results: TestResult[] = []
  const sync = await BarretenbergSync.initSingleton()

  for (const [label, input, expectExists] of FR_INPUTS) {
    const name = `syncShim_bn254FrSqrt_${label}`
    const start = Date.now()
    try {
      const buf = toField(input)
      // Same call shape upstream v4 foundation's Fr.sqrt uses.
      const shim = sync.bn254FrSqrt({ input: buf })
      const nativeRaw = await api.bn254FrSqrt(buf)

      const checks: string[] = []
      if (nativeRaw.length !== 33) checks.push(`native length ${nativeRaw.length} not 33`)
      if (shim.value.length !== 32) checks.push(`shim value length ${shim.value.length} not 32`)
      if (eulerHasRoot(input, FR_MODULUS) !== expectExists) checks.push("euler sanity")
      if (shim.isSquareRoot !== expectExists) checks.push("shim exists flag")
      if ((nativeRaw[0] === 1) !== expectExists) checks.push("native exists flag")

      if (expectExists && shim.isSquareRoot && nativeRaw[0] === 1) {
        const shimValue = toBigInt(shim.value)
        const nativeValue = toBigInt(nativeRaw.slice(1, 33))
        if (canonical(shimValue, FR_MODULUS) !== canonical(nativeValue, FR_MODULUS)) {
          checks.push("canonical root")
        }
        // Independent of native, so both impls drifting together still fails.
        if ((shimValue * shimValue) % FR_MODULUS !== input % FR_MODULUS) {
          checks.push("root squares back")
        }
      } else if (!expectExists && !shim.isSquareRoot && !isZeroed(shim.value)) {
        checks.push("shim value zeroed on no root")
      }

      results.push({
        name,
        category: "sync-shim",
        status: checks.length === 0 ? "pass" : "fail",
        expected: `exists:${expectExists}`,
        actual: checks.length === 0 ? "match" : `mismatched: ${checks.join(", ")}`,
        durationMs: Date.now() - start,
      })
    } catch (err: any) {
      results.push({
        name,
        category: "sync-shim",
        status: "fail",
        error: err.message,
        durationMs: Date.now() - start,
      })
    }
  }

  for (const [label, input, expectExists] of FQ_INPUTS) {
    const name = `syncShim_bn254FqSqrt_${label}`
    const start = Date.now()
    try {
      const buf = toField(input)
      const shim = sync.bn254FqSqrt({ input: buf })
      const native = await api.bn254FqSqrt(buf)

      const checks: string[] = []
      if (native.sqrt.length !== 32) checks.push(`native sqrt length ${native.sqrt.length} not 32`)
      if (shim.value.length !== 32) checks.push(`shim value length ${shim.value.length} not 32`)
      if (eulerHasRoot(input, FQ_MODULUS) !== expectExists) checks.push("euler sanity")
      if (shim.isSquareRoot !== expectExists) checks.push("shim exists flag")
      if (native.exists !== expectExists) checks.push("native exists flag")

      if (expectExists && shim.isSquareRoot && native.exists) {
        const shimValue = toBigInt(shim.value)
        const nativeValue = toBigInt(native.sqrt)
        // Fq is p === 3 mod 4, so both sides evaluate the same deterministic closed form and land
        // on the same root. Exact rather than up-to-sign, which would false-pass a negated root.
        if (shimValue !== nativeValue) checks.push("exact root")
        if ((shimValue * shimValue) % FQ_MODULUS !== input % FQ_MODULUS) {
          checks.push("root squares back")
        }
      } else if (!expectExists && !shim.isSquareRoot && !isZeroed(shim.value)) {
        checks.push("shim value zeroed on no root")
      }

      results.push({
        name,
        category: "sync-shim",
        status: checks.length === 0 ? "pass" : "fail",
        expected: `exists:${expectExists}`,
        actual: checks.length === 0 ? "match" : `mismatched: ${checks.join(", ")}`,
        durationMs: Date.now() - start,
      })
    } catch (err: any) {
      results.push({
        name,
        category: "sync-shim",
        status: "fail",
        error: err.message,
        durationMs: Date.now() - start,
      })
    }
  }

  return results
}
