import type { BarretenbergApiNative } from "@aztec/bb.js"
import type { FixtureFile, TestResult } from "./types"
import { fromHex, toHex, hexEqual, pointFromXY, pointToXY } from "./helpers"

export async function runEcdsaK1Tests(
  api: BarretenbergApiNative,
  fixtures: FixtureFile,
): Promise<TestResult[]> {
  const results: TestResult[] = []

  for (const tv of fixtures.tests) {
    const start = Date.now()
    try {
      if (tv.method === "ecdsaSecp256k1ComputePublicKey") {
        const privKey = fromHex(tv.input.privateKey)
        const result = await api.ecdsaComputePublicKey(privKey)
        const actual = pointToXY(result)
        const pass =
          hexEqual(actual.x, tv.output.publicKey.x) &&
          hexEqual(actual.y, tv.output.publicKey.y)
        results.push({
          name: tv.name,
          category: "ecdsa-k1",
          status: pass ? "pass" : "fail",
          expected: `${tv.output.publicKey.x},${tv.output.publicKey.y}`,
          actual: `${actual.x},${actual.y}`,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "ecdsaSecp256k1VerifySignature") {
        const msg = fromHex(tv.input.message)
        const pubKey = new Uint8Array(pointFromXY(tv.input.publicKey.x, tv.input.publicKey.y))
        const sigR = fromHex(tv.input.r)
        const sigS = fromHex(tv.input.s)
        const sigV = new Uint8Array([tv.input.v])
        const result = await api.ecdsaVerifySignature(msg, pubKey, sigR, sigS, sigV)
        results.push({
          name: tv.name,
          category: "ecdsa-k1",
          status: result === tv.output.verified ? "pass" : "fail",
          expected: String(tv.output.verified),
          actual: String(result),
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "ecdsaSecp256k1RecoverPublicKey") {
        const msg = fromHex(tv.input.message)
        const sigR = fromHex(tv.input.r)
        const sigS = fromHex(tv.input.s)
        const sigV = new Uint8Array([tv.input.v])
        const result = await api.ecdsaRecoverPublicKey(msg, sigR, sigS, sigV)
        const actual = pointToXY(result)
        const pass =
          hexEqual(actual.x, tv.output.publicKey.x) &&
          hexEqual(actual.y, tv.output.publicKey.y)
        results.push({
          name: tv.name,
          category: "ecdsa-k1",
          status: pass ? "pass" : "fail",
          expected: `${tv.output.publicKey.x},${tv.output.publicKey.y}`,
          actual: `${actual.x},${actual.y}`,
          durationMs: Date.now() - start,
        })
      }
    } catch (err: any) {
      results.push({
        name: tv.name,
        category: "ecdsa-k1",
        status: "fail",
        error: err.message,
        durationMs: Date.now() - start,
      })
    }
  }

  return results
}
