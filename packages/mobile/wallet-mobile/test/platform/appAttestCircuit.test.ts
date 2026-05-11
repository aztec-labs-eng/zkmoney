import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

const APP_ATTEST_CIRCUIT_SOURCE = resolve(
  process.cwd(),
  "src/platform/appAttest/appAttestCircuit.ts",
)
const APP_ATTEST_CIRCUIT_IMPORT =
  "../../../../../contracts/circuits/app_attest_chain/target/app_attest_chain.json"
const GENERATED_APP_ATTEST_CIRCUIT_MANIFEST = resolve(
  process.cwd(),
  "../../contracts/circuits/app_attest_chain/target/app_attest_chain.json",
)
const GENERATED_APP_ATTEST_VK = resolve(
  process.cwd(),
  "../../contracts/circuits/app_attest_chain/target/vk/vk",
)
const HAS_GENERATED_APP_ATTEST_ARTIFACTS =
  existsSync(GENERATED_APP_ATTEST_CIRCUIT_MANIFEST) && existsSync(GENERATED_APP_ATTEST_VK)

function readSourceConstant(name: string): string {
  const source = readFileSync(APP_ATTEST_CIRCUIT_SOURCE, "utf8")
  const match = source.match(new RegExp(`${name} =\\n?\\s*"([^"]+)"`))

  if (!match) {
    throw new Error(`Could not find ${name} in appAttestCircuit.ts`)
  }

  return match[1]
}

describe.skipIf(!HAS_GENERATED_APP_ATTEST_ARTIFACTS)("appAttestCircuit", () => {
  it("bundles the App Attest circuit manifest", () => {
    const source = readFileSync(APP_ATTEST_CIRCUIT_SOURCE, "utf8")
    const generatedManifest = readFileSync(GENERATED_APP_ATTEST_CIRCUIT_MANIFEST, "utf8")
    const manifest = JSON.parse(generatedManifest) as {
      bytecode: string
      hash: string
    }

    expect(source).toContain(APP_ATTEST_CIRCUIT_IMPORT)
    expect(manifest.hash).toBe("1086369153809249255")
    expect(manifest.bytecode.length).toBeGreaterThan(7_000_000)
  })

  it("bundles the generated vkey and pins its trusted hash", () => {
    const expectedHash = readSourceConstant("EXPECTED_APP_ATTEST_VKEY_HASH")
    const vkeyBase64 = readSourceConstant("const APP_ATTEST_VK_BASE64")
    const generatedVkeyBase64 = readFileSync(GENERATED_APP_ATTEST_VK).toString("base64")

    expect(vkeyBase64).toHaveLength(4908)
    expect(Buffer.from(vkeyBase64, "base64")).toHaveLength(3680)
    expect(vkeyBase64).toBe(generatedVkeyBase64)
    expect(expectedHash).toBe("0x22002cdd2510ca508438f043147a5546efbb4fe45055016a45d22b80d176291e")
  })
})
