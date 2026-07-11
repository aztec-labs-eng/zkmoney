/**
 * v5 proving smoke (throwaway): verify an arbitrary flat ChonkProof .bin with the trusted bb.js WASM
 * verifier, against the shipped HidingKernelToRollup protocol VK — the same path the sequencer's
 * client-proof validator uses. Also re-verifies the captured device proof as a control.
 *
 *   pnpm -C packages/sdk exec tsx scripts/v5-verify-proof-file.ts <proof.bin>
 */
import { readFileSync } from "node:fs"
import { Barretenberg, BackendType } from "@aztec/bb.js"
import { ProtocolCircuitVks } from "@aztec/noir-protocol-circuits-types/server/vks"

const DUMP = "/Users/jack-sw/codes/obsidion/obsidion-monorepo/obsidion-wallet/packages/sdk/scripts/v5-device-proof.json"

function toFields(bytes: Uint8Array): Uint8Array[] {
  const f: Uint8Array[] = []
  for (let i = 0; i < bytes.length; i += 32) f.push(bytes.subarray(i, i + 32))
  return f
}

async function main() {
  const proofPath = process.argv[2]
  const api = await Barretenberg.new({ backend: BackendType.Wasm })
  const vk = new Uint8Array((ProtocolCircuitVks as Record<string, { keyAsBytes: Uint8Array }>)["HidingKernelToRollup"].keyAsBytes)
  console.log(`[wasm] shipped HidingKernelToRollup vk: ${vk.length} bytes`)

  const dump = JSON.parse(readFileSync(DUMP, "utf8"))
  const deviceProof = new Uint8Array(Buffer.from(dump.proofB64, "base64"))
  const dres = await api.chonkVerifyFromFields({ proof: toFields(deviceProof), vk })
  console.log(`[wasm] CONTROL device proof (${deviceProof.length / 32} fields): valid=${dres.valid}`)

  if (proofPath) {
    const p = new Uint8Array(readFileSync(proofPath))
    const r = await api.chonkVerifyFromFields({ proof: toFields(p), vk })
    console.log(`[wasm] FILE ${proofPath} (${p.length / 32} fields): valid=${r.valid}`)
  }
  await api.destroy()
}

main().catch((e) => {
  console.error("[wasm] failed:", e)
  process.exit(1)
})
