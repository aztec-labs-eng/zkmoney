/**
 * v5 proving smoke (throwaway): verify the on-device ULTRA-HONK (App Attest cert-chain) proof with
 * the trusted bb.js WASM UltraHonkBackend — the same path packages/sdk/scripts/app-attest/
 * generate-cert-chain-proof.mjs uses. Reads the dump captured by v5-ultrahonk-sink.mjs, rebuilds the
 * backend from the compiled app_attest_chain circuit, checks device-vk == bb.js-vk, and verifies.
 *
 *   pnpm -C packages/sdk exec tsx scripts/v5-ultrahonk-verify.ts
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"

const DUMP = join(dirname(fileURLToPath(import.meta.url)), "v5-ultrahonk-proof.json")
const CIRCUIT =
  "/Users/jack-sw/codes/obsidion/obsidion-monorepo/obsidion-wallet/packages/contracts/src/artifacts/target/app_attest_chain/app_attest_chain.json"

async function main() {
  const dump = JSON.parse(readFileSync(DUMP, "utf8"))
  const proof = new Uint8Array(Buffer.from(dump.proofB64, "base64"))
  const publicInputs = dump.publicInputsHex as string[]
  console.log(`[uh-verify] device proof: ${dump.numProofFields} fields, ${dump.numPublicInputs} public inputs`)

  const acir = JSON.parse(readFileSync(CIRCUIT, "utf8"))
  console.log(`[uh-verify] circuit noir_version: ${acir.noir_version}`)

  // Match mobile's ultra_honk_settings (poseidon2 + ZK + no IPA) via verifierTarget: "noir-recursive".
  const api = await Barretenberg.new({})
  const backend = new UltraHonkBackend(acir.bytecode, api)
  try {
    const vkDevice = new Uint8Array(Buffer.from(dump.vkB64, "base64"))
    const vkBb = await backend.getVerificationKey({ verifierTarget: "noir-recursive" })
    const vkMatch = vkDevice.length === vkBb.length && vkDevice.every((b, i) => b === vkBb[i])
    console.log(`[uh-verify] device vk ${vkDevice.length}B vs bb.js vk ${vkBb.length}B -> match=${vkMatch}`)

    const verified = await backend.verifyProof({ proof, publicInputs }, { verifierTarget: "noir-recursive" })
    console.log(`[uh-verify] ==> device UltraHonk proof valid = ${verified}`)
  } finally {
    await api.destroy().catch(() => {})
  }
}

main().catch((e) => {
  console.error("[uh-verify] failed:", e)
  process.exit(1)
})
