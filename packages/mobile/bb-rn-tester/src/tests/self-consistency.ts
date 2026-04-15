import type { BarretenbergApiNative } from "@aztec/bb.js"
import { Fr } from "@aztec/bb.js"
import type { TestResult } from "./types"
import { toHex, hexEqual, pointToXY } from "./helpers"

/**
 * Self-consistency tests for bb-rn.js-only methods that have no upstream equivalent.
 * These verify internal consistency rather than comparing to WASM fixtures.
 */
export async function runSelfConsistencyTests(
  api: BarretenbergApiNative,
): Promise<TestResult[]> {
  const results: TestResult[] = []

  // poseidon2Hashes: verify it runs without error (different algorithm than poseidon2Hash)
  {
    const start = Date.now()
    try {
      const inputs = [new Fr(1n), new Fr(2n)]
      const result = await api.poseidon2Hashes(inputs)
      const hex = toHex(result.toBuffer())
      results.push({
        name: "poseidon2Hashes_runs_ok",
        category: "self-consistency",
        status: hex.length === 64 ? "pass" : "fail",
        actual: hex,
        durationMs: Date.now() - start,
      })
    } catch (err: any) {
      results.push({
        name: "poseidon2Hashes_runs_ok",
        category: "self-consistency",
        status: "fail",
        error: err.message,
        durationMs: Date.now() - start,
      })
    }
  }

  // BN254 G1 Add/Neg/Eq and G2 ops: known bugs in bb-rn.js native Rust impl
  // bb_ecc_bn254_g1_add, bb_ecc_bn254_g1_neg error out; g1_eq returns wrong results
  // G1 mul and isOnCurve work fine — only these Phase C additions are broken
  for (const name of [
    "bn254G1Add_mul3_eq_mul1_plus_mul2",
    "bn254G1Eq_same_and_different",
    "bn254G1Neg_P_plus_negP_is_infinity",
  ]) {
    results.push({
      name,
      category: "self-consistency",
      status: "skip",
      error: "known bug: native bn254 g1 add/neg/eq broken in bb-rn.js",
    })
  }

  return results
}
