// @vitest-environment node
import { expect, it, vi } from "vitest"
import { PROOF_FIELD_COUNT } from "@obsidion/core/constants"
import type { JwtInput } from "@obsidion/sdk"
import { WebZkJwtProver } from "../../../../src/features/paylink/zkJwtProver"

const h = vi.hoisted(() => {
  const generateProof = vi.fn()
  class UltraHonkBackend {
    generateProof = generateProof
  }
  return {
    generateProof,
    acvm: { compressWitness: () => "witness", executeCircuit: async () => ({}) },
    abi: { abiEncode: vi.fn() },
    bb: { Barretenberg: { initSingleton: async () => ({}) }, UltraHonkBackend },
  }
})

vi.mock("@aztec-foundation/noir-acvm_js/web/acvm_js.js", () => h.acvm) // slice-check-ignore: a browser wasm build, which node does not load
vi.mock("@aztec-foundation/noir-noirc_abi/web/noirc_abi_wasm.js", () => h.abi) // slice-check-ignore: a browser wasm build, which node does not load
vi.mock("@aztec-foundation/bb.js", () => h.bb) // slice-check-ignore: a fake instance, so the test runs no real 2^18-gate proof

const JWT: JwtInput = {
  header_and_payload: { storage: [], len: 0 },
  base64_decode_offset: 0,
  signature_limbs: [],
  public_key_e: "1",
  public_key_limbs: [],
  public_key_redc_limbs: [],
  nonce_preimage: 1n,
}

it("proves on the noir-recursive target and returns the proof's fields", async () => {
  h.generateProof.mockResolvedValue({
    proof: new Uint8Array((PROOF_FIELD_COUNT + 1) * 32),
    publicInputs: ["0x7"],
  })
  const result = await new WebZkJwtProver(async () => {}).prove(JWT, "0x1")
  expect(h.generateProof).toHaveBeenCalledWith("witness", { verifierTarget: "noir-recursive" })
  expect(result.proof).toHaveLength(PROOF_FIELD_COUNT)
})
