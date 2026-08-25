#!/usr/bin/env node
/**
 * Cell F fixture — the bundling path, produced the way a real current client would.
 *
 * A client that ships an old zkJWT circuit does NOT replay the old witness: it encodes the input
 * against the old ABI, executes the old ACIR, and proves the result with its own current bb. bb
 * never executes circuits itself, so each of those is a distinct boundary that can fail on its
 * own, and each is recorded separately.
 *
 * The encode and execute stages are the genuinely untested ones — they run beta.22 artifacts
 * through 5.2 tooling. Prove/verify is already covered by cell C.
 *
 * On failure the identical pipeline is re-run over the beta.25 ACIR, through the boundary that
 * failed, so a broken pipeline cannot be mistaken for an old-artifact incompatibility.
 */

import { readFileSync, writeFileSync, mkdirSync } from "fs"
import { join, resolve, dirname } from "path"
import { fileURLToPath, pathToFileURL } from "url"
import { createRequire } from "module"

const __dirname = dirname(fileURLToPath(import.meta.url))
const SDK_ROOT = resolve(__dirname, "../..")
const RECORDS = resolve(SDK_ROOT, "test/fixtures/toolchain/records")
const OUT = join(RECORDS, "fixture-F")
const NEW_PIN = "5.2.0"
const PROOF_SETTINGS = { verifierTarget: "noir-recursive" }

const require = createRequire(import.meta.url)

// Only web-wallet declares these, so they don't resolve from packages/sdk. Addressing the store
// paths directly also makes the pin explicit, which is the point — cell F must run the CURRENT
// client's ABI encoder and ACVM.
const PNPM = resolve(SDK_ROOT, "../../node_modules/.pnpm")
const NOIRC_ABI = join(PNPM, "@aztec+noir-noirc_abi@5.2.0/node_modules/@aztec/noir-noirc_abi")
const ACVM_JS = join(PNPM, "@aztec+noir-acvm_js@5.2.0/node_modules/@aztec/noir-acvm_js")

/** Mirrors the client's Prover.toml layout (see zkJwtProver.ts's zkJwtInputMap). */
function zkJwtInputMap(input, caller) {
  const hex = (x) => "0x" + BigInt(x).toString(16)
  return {
    caller,
    jwt: {
      base64_decode_offset: input.base64_decode_offset,
      signature_limbs: input.signature_limbs.map(hex),
      public_key_e: hex(input.public_key_e),
      public_key_limbs: input.public_key_limbs.map(hex),
      public_key_redc_limbs: input.public_key_redc_limbs.map(hex),
      nonce_preimage: "0x" + BigInt(input.nonce_preimage).toString(16).padStart(64, "0"),
      header_and_payload: {
        len: input.header_and_payload.len,
        storage: input.header_and_payload.storage,
      },
    },
  }
}

async function runPipeline(label, acirPath, caller, input, boundaries) {
  const step = (phase, fn) => {
    try {
      const out = fn()
      boundaries.push({ pipeline: label, phase, status: "ok" })
      return out
    } catch (e) {
      boundaries.push({
        pipeline: label,
        phase,
        status: "failed",
        error: String(e?.message ?? e),
      })
      throw e
    }
  }

  const acir = JSON.parse(readFileSync(acirPath, "utf-8"))

  // 5.2's ABI encoder against the (possibly old) ABI.
  const { abiEncode } = require(join(NOIRC_ABI, "nodejs/noirc_abi_wasm.js"))
  const witnessMap = step("abi_encode", () => abiEncode(acir.abi, zkJwtInputMap(input, caller)))

  // 5.2's ACVM executing the (possibly old) ACIR.
  const { executeCircuit, compressWitness } = require(join(ACVM_JS, "nodejs/acvm_js.js"))
  const bytecode = Uint8Array.from(Buffer.from(acir.bytecode, "base64"))
  const solved = await step("acvm_execute", () =>
    executeCircuit(bytecode, witnessMap, () => {
      throw new Error("zkJWT has no oracles — a foreign call means the wrong circuit")
    }),
  )
  const compressed = step("compress", () => compressWitness(solved))
  return { acir, compressed }
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  const { caller, input } = JSON.parse(readFileSync(join(RECORDS, "logical-input.json"), "utf-8"))
  const acir22 = join(RECORDS, "fixture-5.1.0", "zkJWT.json")
  const acir25 = join(RECORDS, "fixture-5.2.0", "zkJWT.json")

  const boundaries = []
  let record = {
    question: "can the current client execute and prove an OLD zkJWT circuit? (the bundling path)",
    client_pin: NEW_PIN,
    circuit_pin: "5.1.0",
    proof_settings: PROOF_SETTINGS,
    noirc_abi: {
      version: require(join(NOIRC_ABI, "package.json")).version,
      path: NOIRC_ABI,
    },
    acvm_js: { version: require(join(ACVM_JS, "package.json")).version, path: ACVM_JS },
  }

  let solvedOld
  try {
    solvedOld = await runPipeline("beta22_acir", acir22, caller, input, boundaries)
  } catch {
    // Attribution: was it the old artifact, or the pipeline? Re-run the control only as far
    // as the boundary that failed.
    const failed = boundaries.find((b) => b.status === "failed")
    try {
      await runPipeline("beta25_acir_control", acir25, caller, input, boundaries)
    } catch {
      /* recorded in boundaries */
    }
    const controlSame = boundaries.find(
      (b) => b.pipeline === "beta25_acir_control" && b.phase === failed.phase,
    )
    record.verdict =
      controlSame?.status === "ok" ? "old_artifact_incompatible" : "harness_error"
    record.failed_at = failed.phase
    record.boundaries = boundaries
    writeFileSync(join(OUT, "provenance.json"), JSON.stringify(record, null, 2))
    console.log(`verdict=${record.verdict} failed_at=${record.failed_at}`)
    process.exit(record.verdict === "harness_error" ? 1 : 0)
  }

  process.env.CRS_PATH = `${process.env.HOME}/.bb-crs`
  const { Barretenberg, UltraHonkBackend } = await import(
    pathToFileURL(
      `/Users/jack-sw/.aztec/versions/${NEW_PIN}/node_modules/@aztec/bb.js/dest/node/index.js`,
    ).href
  )
  const api = await Barretenberg.new({
    bbPath: `/Users/jack-sw/.aztec/versions/${NEW_PIN}/bin/aztec-bb`,
    crsPath: process.env.CRS_PATH,
  })
  try {
    const backend = new UltraHonkBackend(solvedOld.acir.bytecode, api)

    const vkBytes = await backend.getVerificationKey(PROOF_SETTINGS)
    boundaries.push({ pipeline: "beta22_acir", phase: "derive_vk", status: "ok" })

    const { proof, publicInputs } = await backend.generateProof(solvedOld.compressed, PROOF_SETTINGS)
    boundaries.push({ pipeline: "beta22_acir", phase: "prove", status: "ok" })

    const verified = await backend.verifyProof({ proof, publicInputs }, PROOF_SETTINGS)
    boundaries.push({
      pipeline: "beta22_acir",
      phase: "local_verify",
      status: verified ? "ok" : "failed",
    })

    const fields = []
    for (let i = 0; i < proof.length; i += 32) {
      fields.push("0x" + Buffer.from(proof.subarray(i, i + 32)).toString("hex"))
    }

    const vk22 = JSON.parse(
      readFileSync(join(RECORDS, "fixture-5.1.0", "provenance.json"), "utf-8"),
    )
    const vkBase64 = Buffer.from(vkBytes).toString("base64")

    writeFileSync(join(OUT, "proof.json"), JSON.stringify({ proof: fields }, null, 2))
    writeFileSync(
      join(OUT, "public_inputs.json"),
      JSON.stringify({ public_inputs: publicInputs }, null, 2),
    )

    record = {
      ...record,
      verdict: verified ? "old_artifact_usable" : "local_verify_failed",
      boundaries,
      locally_verified: verified,
      vk_base64: vkBase64,
      // Must equal vk_22, or the note's hash gate rejects it before verification.
      vk_matches_vk22: vkBase64 === vk22.vk_base64,
      public_inputs: publicInputs,
      public_inputs_match_shared_input:
        JSON.stringify(publicInputs) === JSON.stringify(vk22.public_inputs),
      proof_field_count: fields.length,
    }
    writeFileSync(join(OUT, "provenance.json"), JSON.stringify(record, null, 2))

    console.log(`verdict:                    ${record.verdict}`)
    console.log(`locally verified:           ${record.locally_verified}`)
    console.log(`vk matches vk_22:           ${record.vk_matches_vk22}`)
    console.log(`public inputs match shared: ${record.public_inputs_match_shared_input}`)
    console.log(`noirc_abi ${record.noirc_abi.version} / acvm_js ${record.acvm_js.version}`)
    console.log(`out: ${OUT}`)
  } finally {
    await api.destroy().catch(() => {})
  }
}

main().catch((e) => {
  console.error(`FAILED: ${e.message}`)
  process.exit(1)
})
