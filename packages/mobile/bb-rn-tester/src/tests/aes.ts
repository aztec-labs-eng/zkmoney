import type { BarretenbergApiNative } from "@aztec/bb.js"
import type { FixtureFile, TestResult } from "./types"
import { fromHex, toHex, hexEqual } from "./helpers"

export async function runAesTests(
  api: BarretenbergApiNative,
  fixtures: FixtureFile,
): Promise<TestResult[]> {
  const results: TestResult[] = []

  for (const tv of fixtures.tests) {
    const start = Date.now()
    try {
      if (tv.method === "aesEncrypt") {
        const result = await api.aesEncryptBufferCbc(
          fromHex(tv.input.plaintext),
          fromHex(tv.input.iv),
          fromHex(tv.input.key),
          tv.input.length,
        )
        const actual = toHex(result)
        results.push({
          name: tv.name,
          category: "aes",
          status: hexEqual(actual, tv.output.ciphertext) ? "pass" : "fail",
          expected: tv.output.ciphertext,
          actual,
          durationMs: Date.now() - start,
        })
      } else if (tv.method === "aesDecrypt") {
        const result = await api.aesDecryptBufferCbc(
          fromHex(tv.input.ciphertext),
          fromHex(tv.input.iv),
          fromHex(tv.input.key),
          tv.input.length,
        )
        const actual = toHex(result)
        results.push({
          name: tv.name,
          category: "aes",
          status: hexEqual(actual, tv.output.plaintext) ? "pass" : "fail",
          expected: tv.output.plaintext,
          actual,
          durationMs: Date.now() - start,
        })
      }
    } catch (err: any) {
      results.push({
        name: tv.name,
        category: "aes",
        status: "fail",
        error: err.message,
        durationMs: Date.now() - start,
      })
    }
  }

  return results
}
