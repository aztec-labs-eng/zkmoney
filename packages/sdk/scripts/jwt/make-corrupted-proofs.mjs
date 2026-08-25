#!/usr/bin/env node
/**
 * Produce the corrupted proofs cells A⁻ and D use, and prove they are actually detectable.
 *
 * Corruption is canonical — add 1 to one chosen field, keeping the array length and a valid `Fr`
 * encoding. A malformed length or non-canonical bytes could be rejected during deserialization,
 * before the recursive verifier ever runs, which would make the negative controls vacuous.
 *
 * Each corrupted proof is then verified with its OWN pin's bb and must come back rejected. If it
 * does not, the control is worthless and the cell must not be run.
 */

import { readFileSync, writeFileSync } from "fs"
import { join, resolve, dirname } from "path"
import { fileURLToPath, pathToFileURL } from "url"

const __dirname = dirname(fileURLToPath(import.meta.url))
const RECORDS = resolve(__dirname, "../../test/fixtures/toolchain/records")
const PROOF_SETTINGS = { verifierTarget: "noir-recursive" }
/** Arbitrary but fixed, and recorded — a mid-proof field, well clear of any header. */
const CORRUPT_INDEX = 100
const BN254_FR = 21888242871839275222246405745257275088548364400416034343698204186575808495617n

async function corruptAndCheck(pin) {
  const dir = join(RECORDS, `fixture-${pin}`)
  const prov = JSON.parse(readFileSync(join(dir, "provenance.json"), "utf-8"))
  const { proof } = JSON.parse(readFileSync(join(dir, "proof.json"), "utf-8"))
  const { public_inputs } = JSON.parse(readFileSync(join(dir, "public_inputs.json"), "utf-8"))

  const before = proof[CORRUPT_INDEX]
  const after = "0x" + ((BigInt(before) + 1n) % BN254_FR).toString(16).padStart(64, "0")
  const corrupted = [...proof]
  corrupted[CORRUPT_INDEX] = after

  const versionDir = `/Users/jack-sw/.aztec/versions/${pin}`
  const crsPath = `${process.env.HOME}/.bb-crs`
  process.env.CRS_PATH = crsPath
  const { Barretenberg, UltraHonkBackend } = await import(
    pathToFileURL(join(versionDir, "node_modules/@aztec/bb.js/dest/node/index.js")).href
  )
  const api = await Barretenberg.new({
    bbPath: join(versionDir, "bin/aztec-bb"),
    crsPath,
  })

  const toBytes = (fields) =>
    Buffer.concat(fields.map((f) => Buffer.from(BigInt(f).toString(16).padStart(64, "0"), "hex")))

  try {
    const acir = JSON.parse(readFileSync(join(dir, "zkJWT.json"), "utf-8"))
    const backend = new UltraHonkBackend(acir.bytecode, api)

    const originalOk = await backend.verifyProof(
      { proof: toBytes(proof), publicInputs: public_inputs },
      PROOF_SETTINGS,
    )
    const corruptedOk = await backend.verifyProof(
      { proof: toBytes(corrupted), publicInputs: public_inputs },
      PROOF_SETTINGS,
    ).catch(() => false)

    const record = {
      pin,
      corrupt_index: CORRUPT_INDEX,
      before,
      after,
      origin_pin_verifies_original: originalOk,
      origin_pin_rejects_corrupted: !corruptedOk,
      usable_as_control: originalOk && !corruptedOk,
      bbjs: prov.bbjs,
    }
    writeFileSync(join(dir, "proof-corrupted.json"), JSON.stringify({ proof: corrupted }, null, 2))
    return record
  } finally {
    await api.destroy().catch(() => {})
  }
}

const out = {}
for (const pin of ["5.1.0", "5.2.0"]) {
  out[pin] = await corruptAndCheck(pin)
  const r = out[pin]
  console.log(
    `[${pin}] original verifies=${r.origin_pin_verifies_original} ` +
      `corrupted rejected=${r.origin_pin_rejects_corrupted} → usable=${r.usable_as_control}`,
  )
}
writeFileSync(join(RECORDS, "corruption-controls.json"), JSON.stringify(out, null, 2))
console.log(`record: ${join(RECORDS, "corruption-controls.json")}`)
if (!Object.values(out).every((r) => r.usable_as_control)) {
  console.error("FAILED: a corrupted proof was not rejected by its own pin — controls are vacuous")
  process.exit(1)
}
