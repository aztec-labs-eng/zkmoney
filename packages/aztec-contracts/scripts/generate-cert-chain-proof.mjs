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
 *   node scripts/generate-cert-chain-proof.mjs                # run all sub-circuits
 *   node scripts/generate-cert-chain-proof.mjs nonce           # run only nonce sub-circuit
 *   node scripts/generate-cert-chain-proof.mjs key_derivation  # run only key_derivation
 *   node scripts/generate-cert-chain-proof.mjs cert_verify     # run only cert_verify
 *   node scripts/generate-cert-chain-proof.mjs full            # run the full circuit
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
 * Write Prover.toml and run nargo execute for a single sub-circuit.
 * Returns { success, compiled, error }.
 */
function runSubCircuit(key, fixture) {
  const circuit = SUB_CIRCUITS[key]
  const circuitDir = join(circuitsDir, circuit.name)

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
    return { success: false, compiled: false, error: "compile" }
  }

  // Try nargo execute
  console.log(`\nExecuting ${circuit.name}...`)
  try {
    execSync("nargo execute", {
      cwd: circuitDir,
      stdio: "inherit",
      timeout: 600_000, // 10 minutes
    })
    console.log(`Execute succeeded for ${circuit.name}! Witness is valid.`)
    return { success: true, compiled: true, error: null }
  } catch (error) {
    console.error(`\nExecute FAILED for ${circuit.name}`)
    return { success: false, compiled: true, error: "execute" }
  }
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

  // Determine which circuits to run
  const arg = process.argv[2]
  let circuitKeys

  if (arg && SUB_CIRCUITS[arg]) {
    circuitKeys = [arg]
  } else if (arg) {
    console.error(`Unknown circuit: ${arg}`)
    console.error(`Available: ${Object.keys(SUB_CIRCUITS).join(", ")}`)
    process.exit(1)
  } else {
    // Run all sub-circuits (lightest first), skip full by default
    circuitKeys = ["nonce", "key_derivation", "cert_verify"]
  }

  // Run each circuit and collect results
  const results = {}
  for (const key of circuitKeys) {
    results[key] = runSubCircuit(key, fixture)
  }

  // Summary
  console.log(`\n${"=".repeat(60)}`)
  console.log("SUMMARY")
  console.log("=".repeat(60))
  for (const [key, result] of Object.entries(results)) {
    const circuit = SUB_CIRCUITS[key]
    const status = result.success
      ? "PASS"
      : result.compiled
        ? "FAIL (execute)"
        : "FAIL (compile/OOM)"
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
