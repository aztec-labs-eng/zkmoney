import type { BarretenbergApiNative } from "@aztec/bb.js"
import type { FixtureFile, TestResult } from "./types"
import { fromHex, toHex, hexEqual, pointFromXY, pointToXY } from "./helpers"

export async function runEcdsaR1Tests(
  api: BarretenbergApiNative,
  fixtures: FixtureFile,
): Promise<TestResult[]> {
  const results: TestResult[] = []

  for (const tv of fixtures.tests) {
    const start = Date.now()
    try {
      if (tv.method === "ecdsaSecp256r1ComputePublicKey") {
        const privKey = fromHex(tv.input.privateKey)
        const result = await api.ecdsaSecp256r1ComputePublicKey(privKey)
        const actual = pointToXY(result)
        const pass =
          hexEqual(actual.x, tv.output.publicKey.x) &&
          hexEqual(actual.y, tv.output.publicKey.y)
        results.push({
          name: tv.name,
          category: "ecdsa-r1",
          status: pass ? "pass" : "fail",
          expected: `${tv.output.publicKey.x},${tv.output.publicKey.y}`,
          actual: `${actual.x},${actual.y}`,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "ecdsaSecp256r1VerifySignature") {
        const msg = fromHex(tv.input.message)
        const pubKey = new Uint8Array(pointFromXY(tv.input.publicKey.x, tv.input.publicKey.y))
        // bb-rn.js r1 verify takes a single 65-byte signature (r + s + v)
        const sig = Buffer.concat([fromHex(tv.input.r), fromHex(tv.input.s), new Uint8Array([tv.input.v])])
        const result = await api.ecdsaSecp256r1VerifySignature(msg, pubKey, sig)
        results.push({
          name: tv.name,
          category: "ecdsa-r1",
          status: result === tv.output.verified ? "pass" : "fail",
          expected: String(tv.output.verified),
          actual: String(result),
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "ecdsaSecp256r1RecoverPublicKey") {
        const msg = fromHex(tv.input.message)
        // bb-rn.js r1 recover takes a single 65-byte signature
        const sig = Buffer.concat([fromHex(tv.input.r), fromHex(tv.input.s), new Uint8Array([tv.input.v])])
        const result = await api.ecdsaSecp256r1RecoverPublicKey(msg, sig)
        const actual = pointToXY(result)
        const pass =
          hexEqual(actual.x, tv.output.publicKey.x) &&
          hexEqual(actual.y, tv.output.publicKey.y)
        results.push({
          name: tv.name,
          category: "ecdsa-r1",
          status: pass ? "pass" : "fail",
          expected: `${tv.output.publicKey.x},${tv.output.publicKey.y}`,
          actual: `${actual.x},${actual.y}`,
          durationMs: Date.now() - start,
        })
      }
    } catch (err: any) {
      results.push({
        name: tv.name,
        category: "ecdsa-r1",
        status: "fail",
        error: err.message,
        durationMs: Date.now() - start,
      })
    }
  }

  return results
}
