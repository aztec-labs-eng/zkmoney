#!/usr/bin/env node
/**
 * T0 static screen + S1, offline.
 *
 * T0 decides whether the sandbox cells are reachable at all: the contract declares
 * `[Field; 115]` / `[Field; 458]` and a 7-public-input layout, so a pin whose artifacts differ
 * in any of those shapes cannot be fed to it and the experiment is settled without proving.
 *
 * S1 asks the question that actually decides the bundling mitigation: does bb25 derive the same
 * VK from the OLD ACIR that bb22 did? A bundling client ships the old circuit and proves it with
 * its own current bb, so proof-format drift never enters — only the note's `hash(vk)` gate does.
 * Costs one getVerificationKey call; no sandbox, no proving, no deposit.
 */

import { readFileSync, writeFileSync, existsSync, statSync } from "fs"
import { join, resolve, dirname } from "path"
import { fileURLToPath, pathToFileURL } from "url"
import { createHash } from "crypto"

const __dirname = dirname(fileURLToPath(import.meta.url))
const RECORDS = resolve(__dirname, "../../test/fixtures/toolchain/records")
const OLD_PIN = "5.1.0"
const NEW_PIN = "5.2.0"
/** Identical to the settings both fixtures were built under. */
const PROOF_SETTINGS = { verifierTarget: "noir-recursive" }
/** What paylink_email's claim signature fixes at compile time. */
const CONTRACT_SHAPE = { vk: 115, proof: 458, publicInputs: 7 }

function loadProvenance(pin) {
  const p = join(RECORDS, `fixture-${pin}`, "provenance.json")
  if (!existsSync(p)) throw new Error(`missing fixture provenance for pin ${pin}: ${p}`)
  return JSON.parse(readFileSync(p, "utf-8"))
}

/** S1: bb25 over the beta.22 ACIR. Fallible by design — see the status union below. */
async function s1(oldProv) {
  const crsPath = `${process.env.HOME}/.bb-crs`
  const versionDir = `/Users/jack-sw/.aztec/versions/${NEW_PIN}`
  const bbjs = join(versionDir, "node_modules/@aztec/bb.js/dest/node/index.js")
  const bbBinary = join(versionDir, "bin/aztec-bb")
  const acirPath = join(RECORDS, `fixture-${OLD_PIN}`, "zkJWT.json")

  const base = {
    pin_deriving: NEW_PIN,
    acir_from_pin: OLD_PIN,
    acir_sha256: oldProv.acir_sha256,
    proof_settings: PROOF_SETTINGS,
    bbjs: bbjs,
    bb_binary: bbBinary,
    crs_path: crsPath,
    vk_22_sha256: oldProv.vk_sha256,
  }

  if (!existsSync(acirPath)) {
    return { ...base, status: "harness_error", error: `preserved beta.22 ACIR missing at ${acirPath}` }
  }
  const crsFile = join(crsPath, "bn254_g1.dat")
  if (!existsSync(crsFile) || statSync(crsFile).size < 64 * 1024 * 1024) {
    return { ...base, status: "harness_error", error: `CRS missing or short at ${crsFile}` }
  }

  process.env.CRS_PATH = crsPath
  const { Barretenberg, UltraHonkBackend } = await import(pathToFileURL(bbjs).href)
  const api = await Barretenberg.new({ bbPath: bbBinary, crsPath })
  try {
    const acir = JSON.parse(readFileSync(acirPath, "utf-8"))
    const backend = new UltraHonkBackend(acir.bytecode, api)
    const vkBytes = await backend.getVerificationKey(PROOF_SETTINGS)
    const buf = Buffer.from(vkBytes)
    const sha = createHash("sha256").update(buf).digest("hex")
    return {
      ...base,
      status: sha === oldProv.vk_sha256 ? "equal" : "different",
      vk_bb25_over_acir22_sha256: sha,
      vk_bb25_over_acir22_base64: buf.toString("base64"),
      vk_field_count: buf.length / 32,
    }
  } catch (e) {
    // bb25 refusing the old ACIR is itself a finding; it must skip only F, never abort T0.
    return { ...base, status: "incompatible", error: String(e && e.message ? e.message : e) }
  } finally {
    await api.destroy().catch(() => {})
  }
}

async function main() {
  const oldProv = loadProvenance(OLD_PIN)
  const newProv = loadProvenance(NEW_PIN)

  const shapes = {
    vk_field_count: { old: oldProv.vk_field_count, new: newProv.vk_field_count, contract: CONTRACT_SHAPE.vk },
    proof_field_count: { old: oldProv.proof_field_count, new: newProv.proof_field_count, contract: CONTRACT_SHAPE.proof },
    public_input_count: { old: oldProv.public_input_count, new: newProv.public_input_count, contract: CONTRACT_SHAPE.publicInputs },
  }
  const shapeFailures = Object.entries(shapes)
    .filter(([, v]) => v.old !== v.contract || v.new !== v.contract)
    .map(([k, v]) => `${k}: old=${v.old} new=${v.new} contract=${v.contract}`)

  const verdict = shapeFailures.length ? "terminal-shape-incompatible" : "continue"

  const identicalPublicInputs =
    JSON.stringify(oldProv.public_inputs) === JSON.stringify(newProv.public_inputs)
  const sameInput = oldProv.prover_toml_sha256 === newProv.prover_toml_sha256

  const s1Result = verdict === "continue" ? await s1(oldProv) : { status: "skipped", reason: verdict }

  const record = {
    verdict,
    shape_failures: shapeFailures,
    shapes,
    controlled_input: { same_prover_toml: sameInput, identical_public_inputs: identicalPublicInputs },
    artifacts: {
      acir_sha256: { old: oldProv.acir_sha256, new: newProv.acir_sha256, moved: oldProv.acir_sha256 !== newProv.acir_sha256 },
      vk_sha256: { old: oldProv.vk_sha256, new: newProv.vk_sha256, moved: oldProv.vk_sha256 !== newProv.vk_sha256 },
    },
    toolchains: {
      [OLD_PIN]: { nargo: oldProv.nargo.version.split("\n")[0], bbjs: oldProv.bbjs.version },
      [NEW_PIN]: { nargo: newProv.nargo.version.split("\n")[0], bbjs: newProv.bbjs.version },
    },
    s1: s1Result,
    // Only S1 `equal` makes the bundling path's hash gate satisfiable; F decides the rest.
    downstream: {
      cells_ABCD: verdict === "continue" ? "run" : "skipped",
      cell_F: s1Result.status === "equal" ? "mandatory" : `skipped (S1=${s1Result.status})`,
    },
  }

  const out = join(RECORDS, "t0-static-screen.json")
  writeFileSync(out, JSON.stringify(record, null, 2))

  console.log(`verdict:              ${verdict}`)
  if (shapeFailures.length) console.log(`shape failures:       ${shapeFailures.join("; ")}`)
  console.log(`same Prover.toml:     ${sameInput}`)
  console.log(`identical pub inputs: ${identicalPublicInputs}`)
  console.log(`ACIR moved:           ${record.artifacts.acir_sha256.moved}`)
  console.log(`vk moved:             ${record.artifacts.vk_sha256.moved}`)
  console.log(`S1 (bb25 over ACIR_22): ${s1Result.status}`)
  if (s1Result.status === "different") {
    console.log(`  vk_22        = ${s1Result.vk_22_sha256}`)
    console.log(`  bb25(ACIR22) = ${s1Result.vk_bb25_over_acir22_sha256}`)
  }
  if (s1Result.error) console.log(`  error: ${s1Result.error}`)
  console.log(`cell F:               ${record.downstream.cell_F}`)
  console.log(`record: ${out}`)
}

main().catch((e) => {
  console.error(`FAILED: ${e.message}`)
  process.exit(1)
})
