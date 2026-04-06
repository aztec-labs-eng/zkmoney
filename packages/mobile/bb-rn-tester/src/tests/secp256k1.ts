import type { BarretenbergApiNative } from "@aztec/bb.js"
import type { FixtureFile, TestResult } from "./types"
import { fromHex, toHex, hexEqual, pointFromXY, pointToXY } from "./helpers"

export async function runSecp256k1Tests(
  api: BarretenbergApiNative,
  fixtures: FixtureFile,
): Promise<TestResult[]> {
  const results: TestResult[] = []

  for (const tv of fixtures.tests) {
    const start = Date.now()
    try {
      if (tv.method === "secp256k1Mul") {
        const point = new Uint8Array(pointFromXY(tv.input.point.x, tv.input.point.y))
        const scalar = fromHex(tv.input.scalar)
        const result = await api.eccSecp256k1Mul(point, scalar)
        const actual = pointToXY(result)
        const pass =
          hexEqual(actual.x, tv.output.point.x) && hexEqual(actual.y, tv.output.point.y)
        results.push({
          name: tv.name,
          category: "secp256k1",
          status: pass ? "pass" : "fail",
          expected: `${tv.output.point.x},${tv.output.point.y}`,
          actual: `${actual.x},${actual.y}`,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "secp256k1Reduce512") {
        const data = fromHex(tv.input.data)
        const result = await api.eccSecp256k1Reduce512BufferModCircuitModulus(data)
        const actual = toHex(result)
        results.push({
          name: tv.name,
          category: "secp256k1",
          status: hexEqual(actual, tv.output.value) ? "pass" : "fail",
          expected: tv.output.value,
          actual,
          durationMs: Date.now() - start,
        })
      }
    } catch (err: any) {
      results.push({
        name: tv.name,
        category: "secp256k1",
        status: "fail",
        error: err.message,
        durationMs: Date.now() - start,
      })
    }
  }

  return results
}
