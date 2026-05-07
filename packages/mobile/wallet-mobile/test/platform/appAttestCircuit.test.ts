import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

const APP_ATTEST_CIRCUIT_SOURCE = resolve(
  process.cwd(),
  "src/platform/appAttest/appAttestCircuit.ts",
)
const APP_ATTEST_CIRCUIT_MANIFEST = resolve(
  process.cwd(),
  "../../contracts/src/artifacts/target/app_attest_chain/app_attest_chain.json",
)
const GENERATED_APP_ATTEST_CIRCUIT_MANIFEST = resolve(
  process.cwd(),
  "../../contracts/circuits/app_attest_chain/target/app_attest_chain.json",
)
const GENERATED_APP_ATTEST_VK = resolve(
  process.cwd(),
  "../../contracts/circuits/app_attest_chain/target/vk/vk",
)

function readSourceConstant(name: string): string {
  const source = readFileSync(APP_ATTEST_CIRCUIT_SOURCE, "utf8")
  const match = source.match(new RegExp(`${name} =\\n?\\s*"([^"]+)"`))

  if (!match) {
    throw new Error(`Could not find ${name} in appAttestCircuit.ts`)
  }

  return match[1]
}

describe("appAttestCircuit", () => {
  it("bundles the App Attest circuit manifest", () => {
    const bundledManifest = readFileSync(APP_ATTEST_CIRCUIT_MANIFEST, "utf8")
    const generatedManifest = readFileSync(GENERATED_APP_ATTEST_CIRCUIT_MANIFEST, "utf8")
    const manifest = JSON.parse(bundledManifest) as {
      bytecode: string
      hash: string
    }

    expect(bundledManifest).toBe(generatedManifest)
    expect(manifest.hash).toBe("4873938124490953179")
    expect(manifest.bytecode.length).toBeGreaterThan(7_000_000)
  })

  it("bundles the generated vkey and pins its trusted hash", () => {
    const expectedHash = readSourceConstant("EXPECTED_APP_ATTEST_VKEY_HASH")
    const vkeyBase64 = readSourceConstant("const APP_ATTEST_VK_BASE64")
    const generatedVkeyBase64 = readFileSync(GENERATED_APP_ATTEST_VK).toString("base64")

    expect(vkeyBase64).toHaveLength(4908)
    expect(Buffer.from(vkeyBase64, "base64")).toHaveLength(3680)
    expect(vkeyBase64).toBe(generatedVkeyBase64)
    expect(expectedHash).toBe("0x29ae99784dd65b959c2de8b4e7334e8cae67bc26166612559fb0bd24c9bbbd20")
  })
})
