import type { BarretenbergApiNative } from "@aztec/bb.js"
import type { FixtureFile, TestResult } from "./types"
import { fromHex, toHex, hexEqual, pointFromXY, pointToXY } from "./helpers"

export async function runGrumpkinTests(
  api: BarretenbergApiNative,
  fixtures: FixtureFile,
): Promise<TestResult[]> {
  const results: TestResult[] = []

  for (const tv of fixtures.tests) {
    const start = Date.now()
    try {
      if (tv.method === "grumpkinMul") {
        const point = pointFromXY(tv.input.point.x, tv.input.point.y)
        const scalar = fromHex(tv.input.scalar)
        const result = await api.eccGrumpkinMul(point, scalar)
        const actual = pointToXY(result)
        const pass =
          hexEqual(actual.x, tv.output.point.x) && hexEqual(actual.y, tv.output.point.y)
        results.push({
          name: tv.name,
          category: "grumpkin",
          status: pass ? "pass" : "fail",
          expected: `${tv.output.point.x},${tv.output.point.y}`,
          actual: `${actual.x},${actual.y}`,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "grumpkinAdd") {
        const pointA = pointFromXY(tv.input.pointA.x, tv.input.pointA.y)
        const pointB = pointFromXY(tv.input.pointB.x, tv.input.pointB.y)
        const result = await api.eccGrumpkinAdd(pointA, pointB)
        const actual = pointToXY(result)
        const pass =
          hexEqual(actual.x, tv.output.point.x) && hexEqual(actual.y, tv.output.point.y)
        results.push({
          name: tv.name,
          category: "grumpkin",
          status: pass ? "pass" : "fail",
          expected: `${tv.output.point.x},${tv.output.point.y}`,
          actual: `${actual.x},${actual.y}`,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "grumpkinReduce512") {
        const data = fromHex(tv.input.data)
        const result = await api.eccGrumpkinReduce512BufferModCircuitModulus(data)
        const actual = toHex(result)
        results.push({
          name: tv.name,
          category: "grumpkin",
          status: hexEqual(actual, tv.output.value) ? "pass" : "fail",
          expected: tv.output.value,
          actual,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "grumpkinBatchMul") {
        const pointsBuf = Buffer.concat(
          tv.input.points.map((p: any) => pointFromXY(p.x, p.y)),
        )
        const scalar = fromHex(tv.input.scalar)
        const result = await api.eccGrumpkinBatchMul(pointsBuf, scalar, tv.input.points.length)
        const expectedPoints: any[] = tv.output.points
        let pass = true
        for (let i = 0; i < expectedPoints.length; i++) {
          const actual = pointToXY(result.slice(i * 64, (i + 1) * 64))
          if (!hexEqual(actual.x, expectedPoints[i].x) || !hexEqual(actual.y, expectedPoints[i].y)) {
            pass = false
            break
          }
        }
        results.push({
          name: tv.name,
          category: "grumpkin",
          status: pass ? "pass" : "fail",
          durationMs: Date.now() - start,
        })
      }
    } catch (err: any) {
      results.push({
        name: tv.name,
        category: "grumpkin",
        status: "fail",
        error: err.message,
        durationMs: Date.now() - start,
      })
    }
  }

  return results
}
