#!/usr/bin/env node
/**
 * Generate Prover.toml from cert chain fixtures and run nargo execute/prove.
 *
 * Supports the main circuit and 3 sub-circuits for local testing:
 *   - app_attest_nonce:          Nonce binding + environment (~10k constraints)
 *   - app_attest_key_derivation: P-256 key ownership + Grumpkin derivation (~105k)
 *   - app_attest_cert_verify:    Both P-384 ECDSA verifications (~200k)
 *   - app_attest_chain:          Full circuit (all steps, ~300k)
 *
 * Usage:
 *   node scripts/generate-cert-chain-proof.mjs                       # execute all sub-circuits
 *   node scripts/generate-cert-chain-proof.mjs nonce                  # execute only nonce
 *   node scripts/generate-cert-chain-proof.mjs key_derivation         # execute only key_derivation
 *   node scripts/generate-cert-chain-proof.mjs cert_verify            # execute only cert_verify
 *   node scripts/generate-cert-chain-proof.mjs full                   # execute the full circuit
 *   node scripts/generate-cert-chain-proof.mjs key_derivation --prove # + generate & verify proof via bb
 */

import { readFileSync, writeFileSync, existsSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { execSync } from "child_process"

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, "..")
const fixtureDir = join(root, "test", "cert-chain")
const circuitsDir = join(root, "contracts", "circuits")

/**
 * Format a JS number array as a TOML hex array string.
 * e.g., [18, 171] -> '["0x12", "0xab"]'
 */
function toTomlHexArray(arr) {
  const hexStrings = arr.map((v) => `"0x${v.toString(16).padStart(2, "0")}"`)
  return `[${hexStrings.join(", ")}]`
}

function toTomlHexScalar(v) {
  return `"0x${v.toString(16).padStart(2, "0")}"`
}

/**
 * Sub-circuit definitions: which fixture fields each circuit needs.
 */
const SUB_CIRCUITS = {
  nonce: {
    name: "app_attest_nonce",
    description: "Nonce binding + environment check (Steps 3-4)",
    fields: (fixture) => [
      `credential_tbs = ${toTomlHexArray(fixture.credential_tbs)}`,
      `auth_data = ${toTomlHexArray(fixture.auth_data)}`,
      `client_data = ${toTomlHexArray(fixture.client_data)}`,
      `environment = ${toTomlHexScalar(fixture.environment)}`,
    ],
  },
  key_derivation: {
    name: "app_attest_key_derivation",
    description: "P-256 key ownership + Grumpkin derivation (Steps 5-7)",
    fields: (fixture) => [
      `credential_tbs = ${toTomlHexArray(fixture.credential_tbs)}`,
      `credential_pk_x = ${toTomlHexArray(fixture.credential_pk_x)}`,
      `credential_pk_y = ${toTomlHexArray(fixture.credential_pk_y)}`,
      `p256_private_key = ${toTomlHexArray(fixture.p256_private_key)}`,
    ],
  },
  cert_verify: {
    name: "app_attest_cert_verify",
    description: "P-384 ECDSA signature verification (Steps 1-2)",
    fields: (fixture) => [
      `apple_root_key_x = ${toTomlHexArray(fixture.apple_root_key_x)}`,
      `apple_root_key_y = ${toTomlHexArray(fixture.apple_root_key_y)}`,
      `intermediate_key_x = ${toTomlHexArray(fixture.intermediate_key_x)}`,
      `intermediate_key_y = ${toTomlHexArray(fixture.intermediate_key_y)}`,
      `intermediate_tbs = ${toTomlHexArray(fixture.intermediate_tbs)}`,
      `intermediate_sig = ${toTomlHexArray(fixture.intermediate_sig)}`,
      `credential_tbs = ${toTomlHexArray(fixture.credential_tbs)}`,
      `credential_sig = ${toTomlHexArray(fixture.credential_sig)}`,
    ],
  },
  full: {
    name: "app_attest_chain",
    description: "Full circuit (all steps)",
    fields: (fixture) => [
      `apple_root_key_x = ${toTomlHexArray(fixture.apple_root_key_x)}`,
      `apple_root_key_y = ${toTomlHexArray(fixture.apple_root_key_y)}`,
      `intermediate_key_x = ${toTomlHexArray(fixture.intermediate_key_x)}`,
      `intermediate_key_y = ${toTomlHexArray(fixture.intermediate_key_y)}`,
      `intermediate_tbs = ${toTomlHexArray(fixture.intermediate_tbs)}`,
      `intermediate_sig = ${toTomlHexArray(fixture.intermediate_sig)}`,
      `credential_tbs = ${toTomlHexArray(fixture.credential_tbs)}`,
      `credential_sig = ${toTomlHexArray(fixture.credential_sig)}`,
      `credential_pk_x = ${toTomlHexArray(fixture.credential_pk_x)}`,
      `credential_pk_y = ${toTomlHexArray(fixture.credential_pk_y)}`,
      `auth_data = ${toTomlHexArray(fixture.auth_data)}`,
      `client_data = ${toTomlHexArray(fixture.client_data)}`,
      `environment = ${toTomlHexScalar(fixture.environment)}`,
      `p256_private_key = ${toTomlHexArray(fixture.p256_private_key)}`,
    ],
  },
}

/**
 * Write Prover.toml and run nargo compile + execute + bb prove for a sub-circuit.
 * Returns { success, compiled, executed, proved, error }.
 */
function runSubCircuit(key, fixture, { prove = false } = {}) {
  const circuit = SUB_CIRCUITS[key]
  const circuitDir = join(circuitsDir, circuit.name)
  const targetDir = join(circuitDir, "target")

  console.log(`\n${"=".repeat(60)}`)
  console.log(`Sub-circuit: ${circuit.name}`)
  console.log(`  ${circuit.description}`)
  console.log("=".repeat(60))

  // Write Prover.toml
  const toml = circuit.fields(fixture).join("\n")
  const proverTomlPath = join(circuitDir, "Prover.toml")
  writeFileSync(proverTomlPath, toml + "\n")
  console.log(`Written: ${proverTomlPath}`)

  // Try nargo compile
  console.log(`\nCompiling ${circuit.name}...`)
  try {
    execSync("nargo compile", {
      cwd: circuitDir,
      stdio: "inherit",
      timeout: 600_000, // 10 minutes
    })
    console.log(`Compile succeeded for ${circuit.name}`)
  } catch (error) {
    console.error(`\nCompile FAILED for ${circuit.name} (may be OOM)`)
    return { success: false, compiled: false, executed: false, proved: false, error: "compile" }
  }

  // Try nargo execute (witness generation)
  console.log(`\nExecuting ${circuit.name}...`)
  try {
    execSync("nargo execute", {
      cwd: circuitDir,
      stdio: "inherit",
      timeout: 600_000, // 10 minutes
    })
    console.log(`Execute succeeded for ${circuit.name}! Witness is valid.`)
  } catch (error) {
    console.error(`\nExecute FAILED for ${circuit.name}`)
    return { success: false, compiled: true, executed: false, proved: false, error: "execute" }
  }

  if (!prove) {
    return { success: true, compiled: true, executed: true, proved: false, error: null }
  }

  // Generate proof via bb (barretenberg)
  const bytecodeFile = join(targetDir, `${circuit.name}.json`)
  const witnessFile = join(targetDir, `${circuit.name}.gz`)
  const proofFile = join(targetDir, "proof")
  const vkFile = join(targetDir, "vk")

  // Step 1: Write verification key (needed by prove)
  console.log(`\nWriting VK for ${circuit.name}...`)
  try {
    execSync(
      `bb write_vk -b "${bytecodeFile}" -o "${vkFile}"`,
      { cwd: circuitDir, stdio: "inherit", timeout: 600_000 },
    )
    console.log(`VK written: ${vkFile}`)
  } catch (error) {
    console.error(`\nWrite VK FAILED for ${circuit.name}`)
    return { success: false, compiled: true, executed: true, proved: false, error: "write_vk" }
  }

  // Step 2: Generate proof (JSON format for readability)
  console.log(`\nProving ${circuit.name} via bb...`)
  try {
    execSync(
      `bb prove -b "${bytecodeFile}" -w "${witnessFile}" -k "${vkFile}" -o "${proofFile}" --output_format json`,
      { cwd: circuitDir, stdio: "inherit", timeout: 600_000 },
    )
    console.log(`Proof generated: ${proofFile}`)
  } catch (error) {
    console.error(`\nProve FAILED for ${circuit.name}`)
    return { success: false, compiled: true, executed: true, proved: false, error: "prove" }
  }

  // Step 3: Verify proof
  // JSON output: target/proof/proof.json, target/proof/public_inputs.json
  // VK output: target/vk/vk
  console.log(`\nVerifying ${circuit.name} proof...`)
  try {
    execSync(
      `bb verify -k "${vkFile}/vk" -p "${proofFile}/proof.json" -i "${proofFile}/public_inputs.json"`,
      { cwd: circuitDir, stdio: "inherit", timeout: 600_000 },
    )
    console.log(`Proof verified for ${circuit.name}!`)
  } catch (error) {
    console.error(`\nVerify FAILED for ${circuit.name}`)
    return { success: false, compiled: true, executed: true, proved: true, error: "verify" }
  }

  return { success: true, compiled: true, executed: true, proved: true, error: null }
}

function main() {
  // Read fixture
  const fixturePath = join(fixtureDir, "cert-chain-valid_dev.json")
  if (!existsSync(fixturePath)) {
    console.error(`Fixture not found: ${fixturePath}`)
    console.error("Run generate-cert-chain-fixtures.mjs first.")
    process.exit(1)
  }

  console.log(`Reading fixture: ${fixturePath}`)
  const fixture = JSON.parse(readFileSync(fixturePath, "utf-8"))

  // Parse args: [circuit_name] [--prove]
  const args = process.argv.slice(2)
  const prove = args.includes("--prove")
  const circuitArg = args.find((a) => !a.startsWith("--"))
  let circuitKeys

  if (circuitArg && SUB_CIRCUITS[circuitArg]) {
    circuitKeys = [circuitArg]
  } else if (circuitArg) {
    console.error(`Unknown circuit: ${circuitArg}`)
    console.error(`Available: ${Object.keys(SUB_CIRCUITS).join(", ")}`)
    process.exit(1)
  } else {
    // Run all sub-circuits (lightest first), skip full by default
    circuitKeys = ["nonce", "key_derivation", "cert_verify"]
  }

  if (prove) {
    console.log("Mode: compile + execute + prove (bb)")
  } else {
    console.log("Mode: compile + execute only (use --prove to generate proofs)")
  }

  // Run each circuit and collect results
  const results = {}
  for (const key of circuitKeys) {
    results[key] = runSubCircuit(key, fixture, { prove })
  }

  // Summary
  console.log(`\n${"=".repeat(60)}`)
  console.log("SUMMARY")
  console.log("=".repeat(60))
  for (const [key, result] of Object.entries(results)) {
    const circuit = SUB_CIRCUITS[key]
    let status
    if (result.success) {
      status = prove ? "PASS (proved + verified)" : "PASS (witness)"
    } else {
      status = `FAIL (${result.error})`
    }
    console.log(`  ${circuit.name}: ${status}`)
  }

  const allPassed = Object.values(results).every((r) => r.success)
  if (!allPassed) {
    process.exit(1)
  }
}

console.log("Generating cert chain proofs...")
try {
  main()
  console.log("\nDone!")
} catch (error) {
  console.error("\nError:", error)
  process.exit(1)
}
