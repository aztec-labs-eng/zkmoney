/**
 * v5 proving smoke (throwaway): cross-verify the ON-DEVICE chonk proof with bb.js WASM.
 *
 * The native aarch64 ChonkNativeVerifier false-negatives a valid proof at the IPA G_0 check, so
 * the device patch returns the proof anyway. This script takes the exact proof bytes the device
 * produced (dumped via v5-proof-sink.mjs) and runs them through the bb.js WASM verifier — the same
 * verifier that accepts proofs on the Node proxy. valid=true ⇒ the on-device prover is correct and
 * the native verifier is the sole bug.
 *
 * The verify vk is NOT dumped from the device (the mobile native chonk_prove skips compute_vk, so
 * the dumped vk is empty). It's a protocol-circuit vk — the server verifier (bb-prover
 * batch_chonk_verifier) verifies client IVC proofs with ProtocolCircuitVks['HidingKernelToRollup']
 * (private-only tx) or 'HidingKernelToPublic'. We try both against the device proof and report
 * which validates.
 *
 * verify uses `chonkVerifyFromFields({ proof, vk })`: proof = flat 32-byte fields WITH public inputs
 * prepended (exactly the device's proofBuf, mirrors bb-prover's verifyChonkProof).
 *
 * Run from packages/sdk (resolves the upstream @aztec/bb.js WASM) after a device send:
 *   pnpm -C packages/sdk exec tsx scripts/v5-wasm-verify.ts
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { Barretenberg, BackendType } from "@aztec/bb.js"
import { ProtocolCircuitVks } from "@aztec/noir-protocol-circuits-types/server/vks"

const IN = join(dirname(fileURLToPath(import.meta.url)), "v5-device-proof.json")
const VK_CANDIDATES = ["HidingKernelToRollup", "HidingKernelToPublic"] as const

async function main() {
  const { numFields, proofB64 } = JSON.parse(readFileSync(IN, "utf8"))
  const proofBytes = new Uint8Array(Buffer.from(proofB64, "base64"))
  if (proofBytes.byteLength % 32 !== 0) {
    throw new Error(`proof not field-aligned: ${proofBytes.byteLength} bytes`)
  }
  const fields: Uint8Array[] = []
  for (let i = 0; i < proofBytes.byteLength; i += 32) {
    fields.push(proofBytes.subarray(i, i + 32))
  }
  console.log(`[verify] loaded ${fields.length} fields (device reported ${numFields})`)

  // Force the WASM backend (no native bb subprocess); it auto-inits the SRS on construction.
  const api = await Barretenberg.new({ backend: BackendType.Wasm })

  let anyValid = false
  for (const name of VK_CANDIDATES) {
    const vkData = (ProtocolCircuitVks as Record<string, { keyAsBytes: Uint8Array }>)[name]
    if (!vkData) {
      console.log(`[verify] ${name}: no vk in ProtocolCircuitVks — skipping`)
      continue
    }
    const vk = new Uint8Array(vkData.keyAsBytes)
    const t0 = Date.now()
    try {
      const { valid } = await api.chonkVerifyFromFields({ proof: fields, vk })
      console.log(`[verify] ${name} (vk ${vk.byteLength}B) -> valid=${valid} (${Date.now() - t0}ms)`)
      anyValid ||= valid
    } catch (e) {
      console.log(`[verify] ${name}: threw ${e}`)
    }
  }

  await api.destroy()
  console.log(
    anyValid
      ? "[verify] ✅ on-device proof is cryptographically VALID under bb.js WASM — native verifier is the sole bug"
      : "[verify] ❌ WASM rejected the on-device proof under every candidate vk",
  )
  process.exit(anyValid ? 0 : 3)
}

main().catch((e) => {
  console.error("[verify] failed:", e)
  process.exit(1)
})
