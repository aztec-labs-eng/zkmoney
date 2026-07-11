/**
 * v5 proving smoke (throwaway): isolate WHERE the on-device invalid proof comes from.
 *
 * Reads the device dump (per-circuit bytecode + witness + vk, the EXACT bytes the native prover
 * consumed) captured by v5-proof-sink.mjs, and runs two experiments in Node with bb.js WASM:
 *
 *   [A] compute the device's last-circuit (hiding kernel, zk flavor) vk and compare it to the
 *       shipped ProtocolCircuitVks['HidingKernelToRollup']. Mismatch ⇒ the on-device protocol
 *       circuits differ from what we verify against (bundle / beta.22 mismatch).
 *   [B] re-prove the SAME inputs via bb.js AztecClientBackend (which verifies internally):
 *         prove succeeds ⇒ NATIVE RUST PROVER is the bug (valid inputs, invalid native proof).
 *         prove throws   ⇒ the WITNESSES (witgen/simulator or fork glue) are bad, not the prover.
 *
 * Witness reconstruction (4B-BE index + 32B-BE field → noir WitnessMap → serializeWitness) is
 * byte-validated in scratchpad/witness-roundtrip-probe.ts. Bytecode/witness handling mirrors
 * bb-prover's bb_private_kernel_prover (ungzip bytecode, ungzip(serializeWitness(witness))).
 *
 *   pnpm -C packages/sdk exec tsx scripts/v5-device-reprove.ts
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { gunzipSync } from "node:zlib"
import { Fr } from "@aztec/foundation/curves/bn254"
import { serializeWitness } from "@aztec/noir-noirc_abi"
import { Barretenberg, BackendType, AztecClientBackend } from "@aztec/bb.js"
import { ProtocolCircuitVks } from "@aztec/noir-protocol-circuits-types/server/vks"

const IN = join(dirname(fileURLToPath(import.meta.url)), "v5-device-proof.json")

const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"))
const ungzip = (x: Uint8Array) => new Uint8Array(gunzipSync(Buffer.from(x)))
const eqBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

// 4B-BE index + 32B-BE field  ->  noir WitnessMap (Map<number, "0x"hex>)
function witnessFromBinary(bin: Uint8Array): Map<number, string> {
  const wm = new Map<number, string>()
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  for (let o = 0; o + 36 <= bin.byteLength; o += 36) {
    wm.set(dv.getUint32(o, false), Fr.fromBuffer(Buffer.from(bin.subarray(o + 4, o + 36))).toString())
  }
  return wm
}

async function main() {
  const dump = JSON.parse(readFileSync(IN, "utf8"))
  if (!dump.steps) throw new Error("dump has no `steps` — the device build only sent the proof; rebuild with the steps dump and re-send")
  const steps = dump.steps as { functionName: string; bytecodeB64: string; witnessB64: string; vkB64: string }[]
  console.log(`[reprove] ${steps.length} circuits: ${steps.map((s) => s.functionName).join(" -> ")}`)

  const acirBufs = steps.map((s) => ungzip(b64(s.bytecodeB64)))
  const witnessBufs = steps.map((s) => ungzip(serializeWitness(witnessFromBinary(b64(s.witnessB64)))))
  const vkBufs = steps.map((s) => b64(s.vkB64))
  const names = steps.map((s) => s.functionName)

  const api = await Barretenberg.new({ backend: BackendType.Wasm })
  const shippedVk = new Uint8Array((ProtocolCircuitVks as Record<string, { keyAsBytes: Uint8Array }>)["HidingKernelToRollup"].keyAsBytes)

  // [A] vk comparison
  const lastIdx = acirBufs.length - 1
  const computed = await api.chonkComputeVk({ circuit: { name: names[lastIdx], bytecode: acirBufs[lastIdx] }, useZkFlavor: true })
  const vkMatch = eqBytes(new Uint8Array(computed.bytes), shippedVk)
  console.log(`[reprove][A] last "${names[lastIdx]}": computed vk ${computed.bytes.length}B vs shipped HidingKernelToRollup ${shippedVk.length}B -> match=${vkMatch}`)

  // [B] re-prove the exact device inputs
  let verdict: string
  try {
    const backend = new AztecClientBackend(acirBufs, api, names)
    const t0 = Date.now()
    const result = await backend.prove(witnessBufs, vkBufs)
    const rv = await api.chonkVerifyFromFields({ proof: result.proofFields, vk: shippedVk })
    console.log(
      `[reprove][B] bb.js prove SUCCEEDED in ${Date.now() - t0}ms (${result.proofFields.length} fields); ` +
        `re-proof shipped-vk verify=${rv.valid}; returned-vk==shipped=${eqBytes(new Uint8Array(result.vk), shippedVk)}`,
    )
    verdict = vkMatch
      ? "bb.js proved + verified the SAME inputs the native prover got → the NATIVE RUST PROVER produces invalid proofs (witgen is fine)."
      : "bb.js proved fine, but device circuit vk ≠ shipped → device protocol circuits differ (bundle/beta.22 mismatch)."
  } catch (e: any) {
    console.log(`[reprove][B] bb.js prove THREW: ${e?.message ?? e}`)
    verdict = vkMatch
      ? "bb.js also rejected the device inputs → the WITNESSES (witgen/simulator or fork glue) are bad, not the prover."
      : "device circuit vk ≠ shipped AND bb.js rejected the inputs → device protocol circuits differ (bundle/beta.22 mismatch)."
  }

  await api.destroy()
  console.log("──────── VERDICT ────────")
  console.log(verdict)
}

main().catch((e) => {
  console.error("[reprove] failed:", e)
  process.exit(1)
})
