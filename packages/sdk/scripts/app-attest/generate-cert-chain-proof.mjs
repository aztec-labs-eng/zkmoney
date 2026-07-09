#!/usr/bin/env node
/**
 * Generate Prover.toml from cert chain fixtures and run nargo execute/prove.
 *
 * Only the full circuit exists today:
 *   - app_attest_chain: Full circuit (all steps, ~300k)
 *
 * Usage:
 *   node scripts/generate-cert-chain-proof.mjs            # compile + execute (witness only)
 *   node scripts/generate-cert-chain-proof.mjs --prove    # + generate & verify proof via bb
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { execSync } from "child_process"
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"

/** On-chain recursive proof size (ObsidionFPC PROOF_SIZE / PROOF_FIELD_COUNT). bb.js may emit ~500. */
const ON_CHAIN_PROOF_FIELD_COUNT = 458

// Must emit the ACIR format @aztec/bb.js expects — use NARGO=aztec-nargo (the pinned toolchain).
const NARGO = process.env.NARGO ?? "nargo"

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, "..", "..")
const fixtureDir = join(root, "test", "fixtures", "cert-chain")
const circuitsDir = join(root, "..", "contracts", "circuits")

/**
 * Format a JS number array as a TOML hex array string.
 * e.g., [18, 171] -> '["0x12", "0xab"]'
 */
function toTomlHexArray(arr) {
  const hexStrings = arr.map((v) => `"0x${v.toString(16).padStart(2, "0")}"`)
  return `[${hexStrings.join(", ")}]`
}

function circuitFields(fixture) {
  return [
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
  ]
}

const SUB_CIRCUITS = {
  // TODO(production): Switch full back to cert-chain-valid_prod.json when the circuit
  // uses APP_ATTEST_ENV_PRODUCTION (see app_attest_chain/src/main.nr).
  full: {
    name: "app_attest_chain",
    description: "Full circuit - development AAGUID (all steps)",
    fixture: "cert-chain-valid_dev.json",
    fields: circuitFields,
  },
}

/**
 * Convert a Uint8Array to a 0x-prefixed hex string.
 */
function uint8ToHex(arr) {
  let hex = "0x"
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i].toString(16).padStart(2, "0")
  }
  return hex
}

/**
 * Prove via @aztec/bb.js UltraHonkBackend — same msgpack FFI path that mobile's
 * bb-rn.js uses. The `bb` CLI's on-disk proof serializer trips an internal
 * bigfield-limb assertion for this circuit on bb 4.3.0-nightly.20260421, while
 * the direct bbapi path returns raw field bytes and works fine. Writes outputs
 * in the layout obsidionFpcFixture / sponsorZk.integration.test consumes:
 *   target/vk/vk                       — binary (N × 32 bytes)
 *   target/proof/proof.json            — { proof: string[] hex }
 *   target/proof/public_inputs.json    — { public_inputs: string[] hex }
 */
async function proveViaBbjs(circuitName, targetDir) {
  const bytecodeFile = join(targetDir, `${circuitName}.json`)
  const witnessFile = join(targetDir, `${circuitName}.gz`)
  const vkDir = join(targetDir, "vk")
  const proofDir = join(targetDir, "proof")
  mkdirSync(vkDir, { recursive: true })
  mkdirSync(proofDir, { recursive: true })

  const acir = JSON.parse(readFileSync(bytecodeFile, "utf-8"))
  const bytecode = acir.bytecode
  const compressedWitness = readFileSync(witnessFile)

  // Match mobile's ultra_honk_settings: poseidon2 + ZK + no IPA.
  const api = await Barretenberg.new({})
  const backend = new UltraHonkBackend(bytecode, api)
  try {
    console.log(`Computing VK via bb.js UltraHonkBackend...`)
    const vkBytes = await backend.getVerificationKey({ verifierTarget: "noir-recursive" })
    writeFileSync(join(vkDir, "vk"), Buffer.from(vkBytes))
    console.log(`VK written: ${join(vkDir, "vk")} (${vkBytes.length} bytes)`)

    console.log(`Proving via bb.js UltraHonkBackend...`)
    const { proof, publicInputs } = await backend.generateProof(compressedWitness, {
      verifierTarget: "noir-recursive",
    })

    // `proof` is a flat Uint8Array of N×32 bytes; split back into hex fields.
    const proofHex = []
    for (let i = 0; i < proof.length; i += 32) {
      proofHex.push(uint8ToHex(proof.subarray(i, i + 32)))
    }
    if (proofHex.length < ON_CHAIN_PROOF_FIELD_COUNT) {
      throw new Error(
        `bb proof too short: need at least ${ON_CHAIN_PROOF_FIELD_COUNT} fields, got ${proofHex.length}`,
      )
    }
    const onChainProofHex = proofHex.slice(0, ON_CHAIN_PROOF_FIELD_COUNT)
    writeFileSync(join(proofDir, "proof.json"), JSON.stringify({ proof: onChainProofHex }, null, 2))
    writeFileSync(
      join(proofDir, "public_inputs.json"),
      JSON.stringify({ public_inputs: publicInputs }, null, 2),
    )
    console.log(
      `Proof written: ${proofDir}/proof.json (${onChainProofHex.length} on-chain fields, bb emitted ${proofHex.length}, ${publicInputs.length} public inputs)`,
    )

    console.log(`Verifying proof via bb.js UltraHonkBackend...`)
    const verified = await backend.verifyProof(
      { proof, publicInputs },
      { verifierTarget: "noir-recursive" },
    )
    if (!verified) throw new Error("Proof did not verify")
    console.log(`Proof verified.`)

    return { proofFields: proofHex, publicInputs, vkBytes }
  } finally {
    await api.destroy().catch(() => {})
  }
}

/**
 * Write Prover.toml and run nargo compile + execute + bb.js prove for a sub-circuit.
 * Returns { success, compiled, executed, proved, error }.
 */
async function runSubCircuit(key, fixture, { prove = false } = {}) {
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
    execSync(`${NARGO} compile`, {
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
    execSync(`${NARGO} execute`, {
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

  // Generate proof + VK via @aztec/bb.js (same FFI path as mobile).
  try {
    await proveViaBbjs(circuit.name, targetDir)
  } catch (error) {
    console.error(`\nProve FAILED for ${circuit.name}:`, error?.message ?? error)
    return { success: false, compiled: true, executed: true, proved: false, error: "prove" }
  }

  return { success: true, compiled: true, executed: true, proved: true, error: null }
}

async function main() {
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
    circuitKeys = ["full"]
  }

  if (prove) {
    console.log("Mode: compile + execute + prove (bb)")
  } else {
    console.log("Mode: compile + execute only (use --prove to generate proofs)")
  }

  // Run each circuit with its own fixture
  const results = {}
  for (const key of circuitKeys) {
    const circuit = SUB_CIRCUITS[key]
    const fixturePath = join(fixtureDir, circuit.fixture)
    if (!existsSync(fixturePath)) {
      console.error(`Fixture not found: ${fixturePath}`)
      console.error("Run generate-cert-chain-fixtures.mjs first.")
      process.exit(1)
    }
    console.log(`Reading fixture: ${fixturePath}`)
    const fixture = JSON.parse(readFileSync(fixturePath, "utf-8"))
    results[key] = await runSubCircuit(key, fixture, { prove })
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
  await main()
  console.log("\nDone!")
} catch (error) {
  console.error("\nError:", error)
  process.exit(1)
}
