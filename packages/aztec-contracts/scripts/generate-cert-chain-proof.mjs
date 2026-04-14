#!/usr/bin/env node
/**
 * Generate Prover.toml from cert chain fixtures and run nargo execute/prove.
 *
 * The standalone sub-circuits (app_attest_nonce, app_attest_cert_verify, etc.) were
 * removed; everything runs as the unified binary:
 *   - app_attest_chain (packages/aztec-contracts/circuits/app_attest_chain)
 *
 * Usage:
 *   node scripts/generate-cert-chain-proof.mjs              # compile + execute app_attest_chain
 *   node scripts/generate-cert-chain-proof.mjs full # same as no args
 *   node scripts/generate-cert-chain-proof.mjs full --prove # + bb prove + verify
 *
 * With --prove, bb writes vk + proof under:
 *   circuits/app_attest_chain/target/vk/vk
 *   circuits/app_attest_chain/target/proof/proof.json
 *   circuits/app_attest_chain/target/proof/public_inputs.json
 * Integration tests load those paths (not src/artifacts).
 *
 * Deprecated aliases (map to full): nonce, cert_verify, key_derivation
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { execSync } from "child_process"

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, "..")
const fixtureDir = join(root, "test", "fixtures", "cert-chain")
/** Noir package roots live under ./circuits (not contracts/circuits). */
const circuitsDir = join(root, "circuits")

/** @type {Record<string, string>} */
const DEPRECATED_CIRCUIT_ALIASES = {
  nonce: "full",
  cert_verify: "full",
  key_derivation: "full",
}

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
 * Circuit definitions: Noir package name + Prover.toml fields from fixture JSON.
 */
const SUB_CIRCUITS = {
  full: {
    name: "app_attest_chain",
    description: "Full app attest chain circuit (cert verify + nonce binding + Grumpkin outputs)",
    fields: (fixture) => [
      `apple_root_key_x = ${toTomlHexArray(fixture.apple_root_key_x)}`,
      `apple_root_key_y = ${toTomlHexArray(fixture.apple_root_key_y)}`,
      `intermediate_key_x = ${toTomlHexArray(fixture.intermediate_key_x)}`,
      `intermediate_key_y = ${toTomlHexArray(fixture.intermediate_key_y)}`,
      `intermediate_tbs = ${toTomlHexArray(fixture.intermediate_tbs)}`,
      `intermediate_sig = ${toTomlHexArray(fixture.intermediate_sig)}`,
      `credential_tbs = ${toTomlHexArray(fixture.credential_tbs)}`,
      `credential_sig = ${toTomlHexArray(fixture.credential_sig)}`,
      `auth_data = ${toTomlHexArray(fixture.auth_data)}`,
      `client_data = ${toTomlHexArray(fixture.client_data)}`,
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
  mkdirSync(circuitDir, { recursive: true })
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
  const vkDir = join(targetDir, "vk")
  /** bb prove -k expects the VK file, not the directory (see bb prove --help). */
  const vkPath = join(vkDir, "vk")

  // Step 1: Write verification key (needed by prove)
  console.log(`\nWriting VK for ${circuit.name}...`)
  try {
    execSync(
      `bb write_vk -b "${bytecodeFile}" -o "${vkDir}"`,
      { cwd: circuitDir, stdio: "inherit", timeout: 600_000 },
    )
    console.log(`VK written: ${vkPath}`)
  } catch (error) {
    console.error(`\nWrite VK FAILED for ${circuit.name}`)
    return { success: false, compiled: true, executed: true, proved: false, error: "write_vk" }
  }

  // Step 2: Generate proof (JSON format for readability)
  console.log(`\nProving ${circuit.name} via bb...`)
  try {
    execSync(
      `bb prove -b "${bytecodeFile}" -w "${witnessFile}" -k "${vkPath}" -o "${proofFile}" --output_format json`,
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
      `bb verify -k "${vkPath}" -p "${proofFile}/proof.json" -i "${proofFile}/public_inputs.json"`,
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

  if (circuitArg) {
    const resolved =
      SUB_CIRCUITS[circuitArg] ? circuitArg : DEPRECATED_CIRCUIT_ALIASES[circuitArg]
    if (!resolved) {
      console.error(`Unknown circuit: ${circuitArg}`)
      console.error(`Available: ${Object.keys(SUB_CIRCUITS).join(", ")}`)
      console.error(`Deprecated aliases: ${Object.keys(DEPRECATED_CIRCUIT_ALIASES).join(", ")}`)
      process.exit(1)
    }
    if (resolved !== circuitArg) {
      console.warn(
        `Note: "${circuitArg}" is deprecated; running "${resolved}" (unified app_attest_chain).`,
      )
    }
    circuitKeys = [resolved]
  } else {
    circuitKeys = ["full"]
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
