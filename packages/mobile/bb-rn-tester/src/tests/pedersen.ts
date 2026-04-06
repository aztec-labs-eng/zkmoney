import type { BarretenbergApiNative } from "@aztec/bb.js"
import { Fr, Point } from "@aztec/bb.js"
import type { FixtureFile, TestResult } from "./types"
import { fromHex, toHex, hexEqual } from "./helpers"

export async function runPedersenTests(
  api: BarretenbergApiNative,
  fixtures: FixtureFile,
): Promise<TestResult[]> {
  const results: TestResult[] = []

  for (const tv of fixtures.tests) {
    const start = Date.now()
    try {
      if (tv.method === "pedersenHash") {
        const inputs = tv.input.inputs.map((h: string) => Fr.fromBuffer(Buffer.from(fromHex(h))))
        const result = await api.pedersenHash(inputs, tv.input.hashIndex)
        const actual = toHex(result.toBuffer())
        results.push({
          name: tv.name,
          category: "pedersen",
          status: hexEqual(actual, tv.output.hash) ? "pass" : "fail",
          expected: tv.output.hash,
          actual,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "pedersenCommit") {
        const inputs = tv.input.inputs.map((h: string) => Fr.fromBuffer(Buffer.from(fromHex(h))))
        const result = await api.pedersenCommit(inputs, tv.input.hashIndex)
        const buf = result.toBuffer()
        const actualX = toHex(buf.slice(0, 32))
        const actualY = toHex(buf.slice(32, 64))
        const pass =
          hexEqual(actualX, tv.output.point.x) && hexEqual(actualY, tv.output.point.y)
        results.push({
          name: tv.name,
          category: "pedersen",
          status: pass ? "pass" : "fail",
          expected: `x:${tv.output.point.x} y:${tv.output.point.y}`,
          actual: `x:${actualX} y:${actualY}`,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "pedersenHashBuffer") {
        const data = fromHex(tv.input.data)
        const result = await api.pedersenHashBuffer(data, tv.input.hashIndex)
        const actual = toHex(result.toBuffer())
        results.push({
          name: tv.name,
          category: "pedersen",
          status: hexEqual(actual, tv.output.hash) ? "pass" : "fail",
          expected: tv.output.hash,
          actual,
          durationMs: Date.now() - start,
        })
      }
    } catch (err: any) {
      results.push({
        name: tv.name,
        category: "pedersen",
        status: "fail",
        error: err.message,
        durationMs: Date.now() - start,
      })
    }
  }

  return results
}
