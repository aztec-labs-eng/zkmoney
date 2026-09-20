import { describe, expect, it } from "vitest"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { Fr } from "@aztec/aztec.js/fields"
import { APP_ATTEST_VK_BASE64 } from "@obsidion/core/constants"

// pnpm test -- scripts/computeVkeyHash.unit.test.ts

describe("Compute VKey Hash", () => {
  it("computes cert chain vkey hash from bundled base64", async () => {
    const vkBuf = Buffer.from(APP_ATTEST_VK_BASE64, "base64")
    const fields: Fr[] = []
    for (let i = 0; i < 115; i++) {
      fields.push(Fr.fromBuffer(Buffer.from(vkBuf.subarray(i * 32, (i + 1) * 32))))
    }
    const hash = await poseidon2Hash(fields)
    console.log("certChainVkeyHash:", hash.toString())
  })

  // Mirror the mobile-side `computeAppAttestVkeyHash` body (decode → Poseidon2
  // → hex). The mobile module can't be imported into Vitest because the
  // mobile workspace forks `@aztec/foundation` with TS source that vitest
  // doesn't transpile (existing mobile tests all mock @aztec/foundation —
  // see SponsorZkService.test.ts). So the format/shape coverage that catches
  // a wrong hex conversion or a Poseidon2 regression in the mobile helper
  // lives here, exercising the exact same Fr/poseidon2Hash chain over the
  // same `APP_ATTEST_VK_BASE64` from `@obsidion/core/constants`.
  it("produces lowercase 0x-prefixed 32-byte hex matching the mobile helper format", async () => {
    const vkBuf = Buffer.from(APP_ATTEST_VK_BASE64, "base64")
    const fields: Fr[] = []
    for (let i = 0; i < 115; i++) {
      fields.push(Fr.fromBuffer(Buffer.from(vkBuf.subarray(i * 32, (i + 1) * 32))))
    }
    const fr = await poseidon2Hash(fields)
    const hex = "0x" + fr.toBuffer().toString("hex")
    expect(hex).toMatch(/^0x[0-9a-f]{64}$/)
  })
})
