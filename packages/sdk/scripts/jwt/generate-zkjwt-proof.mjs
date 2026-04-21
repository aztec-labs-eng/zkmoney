#!/usr/bin/env node
/**
 * zkJWT standalone circuit: compile, witness, and (optionally) UltraHonk proof + VK via bb.
 *
 * Inputs: uses existing Prover.toml in packages/contracts/circuits/zkJWT/
 *         (populate from tests / JSON.stringify(encodeJwtInput(...)) + BoundedVec layout).
 *
 * Usage (from repo root or packages/sdk):
 *   node packages/sdk/scripts/generate-zkjwt-proof.mjs
 *   node packages/sdk/scripts/generate-zkjwt-proof.mjs --prove
 *
 * Outputs:
 *   target/zkJWT.json     — compiled bytecode (nargo compile)
 *   target/zkJWT.gz       — witness (nargo execute)
 *   target/vk/vk          — verification key (bb write_vk)
 *   target/proof/proof.json
 *   target/proof/public_inputs.json
 *
 * Requires: nargo, bb (barretenberg) on PATH — same as generate-cert-chain-proof.mjs.
 */

import { existsSync, mkdirSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { execSync } from "child_process"

const __dirname = dirname(fileURLToPath(import.meta.url))
const CIRCUIT_DIR = join(__dirname, "../../../contracts/circuits/zkJWT")
const PACKAGE_NAME = "zkJWT"

// Allow overriding the bb binary (the aztec-bundled bb.js CLI under
// ~/.aztec/versions/... lags behind recent nargo ACIR format; install via
// `bbup` and export BB=/path/to/bb to use a matching standalone build).
const BB = process.env.BB ?? "bb"
const NARGO = process.env.NARGO ?? "nargo"

function main() {
  const prove = process.argv.includes("--prove")

  if (!existsSync(CIRCUIT_DIR)) {
    console.error(`Circuit directory not found: ${CIRCUIT_DIR}`)
    process.exit(1)
  }

  const proverToml = join(CIRCUIT_DIR, "Prover.toml")
  if (!existsSync(proverToml)) {
    console.error(`Missing ${proverToml}`)
    process.exit(1)
  }

  const targetDir = join(CIRCUIT_DIR, "target")
  mkdirSync(targetDir, { recursive: true })

  console.log(`Circuit: ${CIRCUIT_DIR}`)
  console.log(`Mode: compile + execute${prove ? " + bb write_vk + prove + verify" : ""}\n`)

  console.log(`nargo compile… (${NARGO})`)
  execSync(`${NARGO} compile`, { cwd: CIRCUIT_DIR, stdio: "inherit", timeout: 600_000 })

  console.log(`\nnargo execute… (${NARGO})`)
  execSync(`${NARGO} execute`, { cwd: CIRCUIT_DIR, stdio: "inherit", timeout: 600_000 })

  if (!prove) {
    console.log(`\nWitness: ${join(targetDir, `${PACKAGE_NAME}.gz`)}`)
    console.log("Re-run with --prove to write VK + proof + public_inputs.json")
    return
  }

  const bytecodeFile = join(targetDir, `${PACKAGE_NAME}.json`)
  const witnessFile = join(targetDir, `${PACKAGE_NAME}.gz`)
  const proofDir = join(targetDir, "proof")
  const vkDir = join(targetDir, "vk")

  mkdirSync(proofDir, { recursive: true })
  mkdirSync(vkDir, { recursive: true })

  console.log(`\nbb write_vk… (${BB})`)
  execSync(`${BB} write_vk -b "${bytecodeFile}" -o "${vkDir}"`, {
    cwd: CIRCUIT_DIR,
    stdio: "inherit",
    timeout: 600_000,
  })

  console.log(`\nbb prove… (${BB})`)
  execSync(
    `${BB} prove -b "${bytecodeFile}" -w "${witnessFile}" -k "${vkDir}" -o "${proofDir}" --output_format json`,
    { cwd: CIRCUIT_DIR, stdio: "inherit", timeout: 600_000 },
  )

  console.log(`\nbb verify… (${BB})`)
  execSync(
    `${BB} verify -k "${vkDir}/vk" -p "${proofDir}/proof.json" -i "${proofDir}/public_inputs.json"`,
    { cwd: CIRCUIT_DIR, stdio: "inherit", timeout: 600_000 },
  )

  console.log("\nDone.")
  console.log(`  VK:           ${vkDir}/vk`)
  console.log(`  Proof:        ${proofDir}/proof.json`)
  console.log(`  Public inputs: ${proofDir}/public_inputs.json`)
}

try {
  main()
} catch (e) {
  console.error(e)
  process.exit(1)
}
