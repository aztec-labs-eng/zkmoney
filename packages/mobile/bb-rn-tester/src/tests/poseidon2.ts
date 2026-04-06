import type { BarretenbergApiNative } from "@aztec/bb.js"
import { Fr } from "@aztec/bb.js"
import type { FixtureFile, TestResult } from "./types"
import { fromHex, toHex, hexEqual } from "./helpers"

export async function runPoseidon2Tests(
  api: BarretenbergApiNative,
  fixtures: FixtureFile,
): Promise<TestResult[]> {
  const results: TestResult[] = []

  for (const tv of fixtures.tests) {
    const start = Date.now()
    try {
      if (tv.method === "poseidon2Hash") {
        const inputs = tv.input.inputs.map((h: string) => Fr.fromBuffer(Buffer.from(fromHex(h))))
        const result = await api.poseidon2Hash(inputs)
        const actual = toHex(result.toBuffer())
        results.push({
          name: tv.name,
          category: "poseidon2",
          status: hexEqual(actual, tv.output.hash) ? "pass" : "fail",
          expected: tv.output.hash,
          actual,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "poseidon2Permutation") {
        const inputs = tv.input.inputs.map((h: string) => Fr.fromBuffer(Buffer.from(fromHex(h))))
        const resultArr = await api.poseidon2Permutation(inputs)
        const actualOutputs = resultArr.map((r) => toHex(r.toBuffer()))
        const expectedOutputs: string[] = tv.output.outputs
        const pass =
          actualOutputs.length === expectedOutputs.length &&
          actualOutputs.every((a, i) => hexEqual(a, expectedOutputs[i]))
        results.push({
          name: tv.name,
          category: "poseidon2",
          status: pass ? "pass" : "fail",
          expected: expectedOutputs.join(","),
          actual: actualOutputs.join(","),
          durationMs: Date.now() - start,
        })
      }
    } catch (err: any) {
      results.push({
        name: tv.name,
        category: "poseidon2",
        status: "fail",
        error: err.message,
        durationMs: Date.now() - start,
      })
    }
  }

  return results
}
