import type { BarretenbergApiNative } from "@aztec/bb.js"
import type { FixtureFile, TestResult } from "./types"
import { fromHex, toHex, hexEqual } from "./helpers"

export async function runBlake2sTests(
  api: BarretenbergApiNative,
  fixtures: FixtureFile,
): Promise<TestResult[]> {
  const results: TestResult[] = []

  for (const tv of fixtures.tests) {
    const start = Date.now()
    try {
      const data = fromHex(tv.input.data)

      if (tv.method === "blake2s") {
        const result = await api.blake2s(data)
        const actual = toHex(result.toBuffer())
        results.push({
          name: tv.name,
          category: "blake2s",
          status: hexEqual(actual, tv.output.hash) ? "pass" : "fail",
          expected: tv.output.hash,
          actual,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "blake2sToField") {
        const result = await api.blake2sToField(data)
        const actual = toHex(result.toBuffer())
        results.push({
          name: tv.name,
          category: "blake2s",
          status: hexEqual(actual, tv.output.field) ? "pass" : "fail",
          expected: tv.output.field,
          actual,
          durationMs: Date.now() - start,
        })
      }
    } catch (err: any) {
      results.push({
        name: tv.name,
        category: "blake2s",
        status: "fail",
        error: err.message,
        durationMs: Date.now() - start,
      })
    }
  }

  return results
}
