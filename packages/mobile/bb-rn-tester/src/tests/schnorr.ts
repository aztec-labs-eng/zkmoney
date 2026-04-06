import type { BarretenbergApiNative } from "@aztec/bb.js"
import type { FixtureFile, TestResult } from "./types"
import { fromHex, toHex, hexEqual, pointFromXY, pointToXY } from "./helpers"

export async function runSchnorrTests(
  api: BarretenbergApiNative,
  fixtures: FixtureFile,
): Promise<TestResult[]> {
  const results: TestResult[] = []

  for (const tv of fixtures.tests) {
    const start = Date.now()
    try {
      if (tv.method === "schnorrComputePublicKey") {
        const privKey = fromHex(tv.input.privateKey)
        const result = await api.schnorrComputePublicKey(privKey)
        const actual = pointToXY(result)
        const pass =
          hexEqual(actual.x, tv.output.publicKey.x) &&
          hexEqual(actual.y, tv.output.publicKey.y)
        results.push({
          name: tv.name,
          category: "schnorr",
          status: pass ? "pass" : "fail",
          expected: `${tv.output.publicKey.x},${tv.output.publicKey.y}`,
          actual: `${actual.x},${actual.y}`,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "schnorrVerifySignature") {
        const msg = fromHex(tv.input.message)
        const pubKey = pointFromXY(tv.input.publicKey.x, tv.input.publicKey.y)
        const sigS = fromHex(tv.input.s)
        const sigE = fromHex(tv.input.e)
        const result = await api.schnorrVerifySignature(msg, pubKey, sigS, sigE)
        results.push({
          name: tv.name,
          category: "schnorr",
          status: result === tv.output.verified ? "pass" : "fail",
          expected: String(tv.output.verified),
          actual: String(result),
          durationMs: Date.now() - start,
        })
      }
    } catch (err: any) {
      results.push({
        name: tv.name,
        category: "schnorr",
        status: "fail",
        error: err.message,
        durationMs: Date.now() - start,
      })
    }
  }

  return results
}
