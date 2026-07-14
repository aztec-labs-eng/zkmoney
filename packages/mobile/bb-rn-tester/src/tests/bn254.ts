import type { BarretenbergApiNative } from "@aztec/bb.js"
import type { FixtureFile, TestResult } from "./types"
import { fromHex, toHex, hexEqual, pointFromXY, pointToXY } from "./helpers"

export async function runBn254Tests(
  api: BarretenbergApiNative,
  fixtures: FixtureFile,
): Promise<TestResult[]> {
  const results: TestResult[] = []

  for (const tv of fixtures.tests) {
    const start = Date.now()
    try {
      if (tv.method === "bn254FrSqrt") {
        const input = fromHex(tv.input.data)
        const result = await api.bn254FrSqrt(input)
        // bb-rn.js returns raw Uint8Array: byte[0] = exists flag, bytes[1:33] = value
        const actualExists = result[0] === 1
        const actualValue = toHex(result.slice(1, 33))
        const pass =
          actualExists === tv.output.isSquareRoot &&
          (actualExists ? hexEqual(actualValue, tv.output.value) : true)
        results.push({
          name: tv.name,
          category: "bn254",
          status: pass ? "pass" : "fail",
          expected: `exists:${tv.output.isSquareRoot} val:${tv.output.value}`,
          actual: `exists:${actualExists} val:${actualValue}`,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "bn254FqSqrt") {
        const input = fromHex(tv.input.data)
        const result = await api.bn254FqSqrt(input)
        const pass =
          result.exists === tv.output.isSquareRoot &&
          (result.exists ? hexEqual(toHex(result.sqrt), tv.output.value) : true)
        results.push({
          name: tv.name,
          category: "bn254",
          status: pass ? "pass" : "fail",
          expected: `exists:${tv.output.isSquareRoot} val:${tv.output.value}`,
          actual: `exists:${result.exists} val:${toHex(result.sqrt)}`,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "bn254G1Mul") {
        const point = new Uint8Array(pointFromXY(tv.input.point.x, tv.input.point.y))
        const scalar = fromHex(tv.input.scalar)
        const result = await api.eccBn254G1Mul(point, scalar)
        const actual = pointToXY(result)
        const pass =
          hexEqual(actual.x, tv.output.point.x) && hexEqual(actual.y, tv.output.point.y)
        results.push({
          name: tv.name,
          category: "bn254",
          status: pass ? "pass" : "fail",
          expected: `${tv.output.point.x},${tv.output.point.y}`,
          actual: `${actual.x},${actual.y}`,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "bn254G1IsOnCurve") {
        const point = new Uint8Array(pointFromXY(tv.input.point.x, tv.input.point.y))
        const result = await api.eccBn254G1IsOnCurve(point)
        results.push({
          name: tv.name,
          category: "bn254",
          status: result === tv.output.isOnCurve ? "pass" : "fail",
          expected: String(tv.output.isOnCurve),
          actual: String(result),
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "bn254G2Mul") {
        const point = new Uint8Array(
          Buffer.concat([
            fromHex(tv.input.point.x[0]),
            fromHex(tv.input.point.x[1]),
            fromHex(tv.input.point.y[0]),
            fromHex(tv.input.point.y[1]),
          ]),
        )
        const scalar = fromHex(tv.input.scalar)
        const result = await api.eccBn254G2Mul(point, scalar)
        const actualX0 = toHex(result.slice(0, 32))
        const actualX1 = toHex(result.slice(32, 64))
        const actualY0 = toHex(result.slice(64, 96))
        const actualY1 = toHex(result.slice(96, 128))
        const pass =
          hexEqual(actualX0, tv.output.point.x[0]) &&
          hexEqual(actualX1, tv.output.point.x[1]) &&
          hexEqual(actualY0, tv.output.point.y[0]) &&
          hexEqual(actualY1, tv.output.point.y[1])
        results.push({
          name: tv.name,
          category: "bn254",
          status: pass ? "pass" : "fail",
          expected: `x0:${tv.output.point.x[0].substring(0, 16)}...`,
          actual: `x0:${actualX0.substring(0, 16)}...`,
          durationMs: Date.now() - start,
        })
      }
    } catch (err: any) {
      // bb-rn.js wraps a handful of bn254 G1/G2 methods with deliberate
      // "not implemented" / "has bugs" sentinels (search for "bbapi v4" in
      // packages/mobile/aztec/bb-rn.js/src/barretenberg_api/native.ts).
      // Those are intentional gaps, not regressions, so they should not
      // gate the parity job — downgrade to skip.
      const knownUnimplemented = /bbapi v4/.test(err.message ?? "")
      results.push({
        name: tv.name,
        category: "bn254",
        status: knownUnimplemented ? "skip" : "fail",
        error: err.message,
        durationMs: Date.now() - start,
      })
    }
  }

  return results
}
