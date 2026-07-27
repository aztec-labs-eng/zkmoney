import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { APP_ATTEST_VK_BASE64 } from "@obsidion/core/constants"
import { describe, expect, it } from "vitest"

const APP_ATTEST_CIRCUIT_SOURCE = resolve(
  process.cwd(),
  "src/platform/appAttest/appAttestCircuit.ts",
)
const APP_ATTEST_CIRCUIT_IMPORT =
  "../../../../../contracts/src/artifacts/target/app_attest_chain/app_attest_chain.json"
const GENERATED_APP_ATTEST_CIRCUIT_MANIFEST = resolve(
  process.cwd(),
  "../../contracts/src/artifacts/target/app_attest_chain/app_attest_chain.json",
)
const GENERATED_APP_ATTEST_VK = resolve(
  process.cwd(),
  "../../contracts/circuits/app_attest_chain/target/vk/vk",
)
const HAS_GENERATED_APP_ATTEST_ARTIFACTS =
  existsSync(GENERATED_APP_ATTEST_CIRCUIT_MANIFEST) && existsSync(GENERATED_APP_ATTEST_VK)

describe.skipIf(!HAS_GENERATED_APP_ATTEST_ARTIFACTS)("appAttestCircuit", () => {
  it("bundles the App Attest circuit manifest", () => {
    const source = readFileSync(APP_ATTEST_CIRCUIT_SOURCE, "utf8")
    const manifest = JSON.parse(readFileSync(GENERATED_APP_ATTEST_CIRCUIT_MANIFEST, "utf8")) as {
      bytecode: string
    }

    expect(source).toContain(APP_ATTEST_CIRCUIT_IMPORT)
    expect(manifest.bytecode.length).toBeGreaterThan(7_000_000)
  })

  it("bundles the generated vkey via core constants", () => {
    const generatedVkeyBase64 = readFileSync(GENERATED_APP_ATTEST_VK).toString("base64")

    expect(APP_ATTEST_VK_BASE64).toHaveLength(4908)
    expect(Buffer.from(APP_ATTEST_VK_BASE64, "base64")).toHaveLength(3680)
    expect(APP_ATTEST_VK_BASE64).toBe(generatedVkeyBase64)
  })
})
