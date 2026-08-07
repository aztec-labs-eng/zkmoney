#!/usr/bin/env node
/**
 * Sync App Attest test data from debug-app-attest-*.json files
 * into contracts/libs/app_attest_lib/src/tests/utils.nr as helper functions.
 */

import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, "..", "..")
const debugDir = path.join(root, "test", "fixtures", "app-attest")
const utilsPath = path.join(
  root,
  "..",
  "contracts",
  "contracts",
  "libs",
  "fpc",
  "src",
  "tests",
  "utils.nr",
)

// Find all app-attest debug files
const debugFiles = fs
  .readdirSync(debugDir)
  .filter((f) => f.startsWith("debug-app-attest-") && f.endsWith(".json"))
  .sort()

if (debugFiles.length === 0) {
  console.error("No app-attest debug files found in", debugDir)
  process.exit(1)
}

function formatByteArray(arr, name, indent = "    ") {
  // Format as rows of 16 bytes
  const rows = []
  for (let i = 0; i < arr.length; i += 16) {
    const chunk = arr.slice(i, Math.min(i + 16, arr.length))
    rows.push(`${indent}    ${chunk.join(", ")},`)
  }
  return `${indent}let ${name} = [\n${rows.join("\n")}\n${indent}];`
}

// [s.lo, s.hi, e.lo, e.hi] limbs from a bb-serialized signature (s || e, each 32 bytes BE),
// matching the TS SchnorrSignature.toLimbFields() wire format schnorr v0.4.0 consumes.
function formatSignatureLimbs(bytes, indent = "    ") {
  const limb = (start) =>
    "0x" + bytes.slice(start, start + 16).reduce((acc, b) => acc * 256n + BigInt(b), 0n).toString(16)
  const limbs = [limb(16), limb(0), limb(48), limb(32)]
  return `${indent}let signature_arr = [\n${limbs.map((l) => `${indent}    ${l},`).join("\n")}\n${indent}];`
}

function generateNoirFunction(testName, json) {
  const description = json.description || testName.replace(/_/g, " ")
  const functionName = `setup_app_attest_${testName}`

  const pubKeyX = formatByteArray(json.backend_pub_key_x, "pub_key_x_arr")
  const pubKeyY = formatByteArray(json.backend_pub_key_y, "pub_key_y_arr")
  const signature = formatSignatureLimbs(json.signature)
  const tpkMHash = formatByteArray(json.tpk_m_hash, "tpk_m_hash_arr")

  return `
/// App Attest fixture: ${description}
pub fn ${functionName}() -> AppAttestInput {
${pubKeyX}
${pubKeyY}
${signature}
${tpkMHash}

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        date: ${json.date},
        tx_index: ${json.tx_index},
        tpk_m_hash: tpk_m_hash_arr,
    }
}`
}

// Generate all functions
let functions = []
for (const debugFile of debugFiles) {
  const debugPath = path.join(debugDir, debugFile)
  const json = JSON.parse(fs.readFileSync(debugPath, "utf8"))
  const testName = debugFile.replace("debug-app-attest-", "").replace(".json", "")
  functions.push(generateNoirFunction(testName, json))
}

// Create the complete utils.nr file
const utilsContent = `/// Auto-generated App Attest test fixtures.
/// DO NOT EDIT - regenerate with: npx tsx scripts/sync-app-attest-to-noir.mjs

pub struct AppAttestInput {
    pub backend_pub_key_x: [u8; 32],
    pub backend_pub_key_y: [u8; 32],
    pub signature: [Field; 4],
    pub date: u64,
    pub tx_index: u16,
    pub tpk_m_hash: [u8; 32],
}

// === APP ATTEST TEST HELPERS (AUTO-GENERATED) ===
${functions.join("\n")}
// === END APP ATTEST TEST HELPERS ===
`

// Ensure output directory exists
fs.mkdirSync(path.dirname(utilsPath), { recursive: true })

// Write to file
fs.writeFileSync(utilsPath, utilsContent)

console.log(`✓ Generated ${functions.length} Noir helper functions in ${utilsPath}`)
