#!/usr/bin/env node
/**
 * Sync attestation test data from debug-attestation-*.json files
 * into contracts/libs/att_verifier_lib/src/tests/utils.nr as helper functions.
 *
 * Usage:
 * 1. First generate the attestation fixtures:
 *    node scripts/generate-attestation-fixtures.mjs
 * 2. Then run this script:
 *    node scripts/sync-attestation-to-noir.mjs
 */

import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, "..")
const debugDir = path.join(root, "test", "twitter")
const utilsPath = path.join(root, "contracts", "libs", "att_verifier_lib", "src", "tests", "utils.nr")

// Find all attestation debug files
const debugFiles = fs
  .readdirSync(debugDir)
  .filter((f) => f.startsWith("debug-attestation-") && f.endsWith(".json"))

if (debugFiles.length === 0) {
  console.error("No attestation debug files found in", debugDir)
  console.error("Run 'node scripts/generate-attestation-fixtures.mjs' first to generate test fixtures")
  process.exit(1)
}

console.log(`Found ${debugFiles.length} attestation fixtures:`)
debugFiles.forEach((file) => console.log(`  - ${file}`))

function formatByteArray(arr, name, indent = "    ") {
  const formatted = arr.map((n) => `${indent}    ${n},`).join("\n")
  return `${indent}let ${name} = [\n${formatted}\n${indent}];`
}

function generateNoirFunction(testName, json) {
  const description = json.description || testName.replace(/_/g, " ")
  const functionName = `setup_attestation_${testName}`

  // Format all the arrays
  const publicKeyX = formatByteArray(json.public_key_x, "public_key_x_arr")
  const publicKeyY = formatByteArray(json.public_key_y, "public_key_y_arr")
  const hash = formatByteArray(json.hash, "hash_arr")
  const signature = formatByteArray(json.signature, "signature_arr")
  const dataHash = formatByteArray(json.data_hash, "data_hash_arr")

  // For BoundedVec arrays, we need both the storage array and length
  const requestUrlLen = json.request_url.length
  const requestUrl = formatByteArray(json.request_url, "request_url_storage")

  const allowedUrlLen = json.allowed_url.length
  const allowedUrl = formatByteArray(json.allowed_url, "allowed_url_storage")

  const plainJsonLen = json.plain_json_response.length
  const plainJson = formatByteArray(json.plain_json_response, "plain_json_storage")

  return `
/// Attestation input for testing: ${description}
pub fn ${functionName}() -> AttestationInput {
${publicKeyX}
${publicKeyY}
${hash}
${signature}
${requestUrl}
${allowedUrl}
${dataHash}
${plainJson}

    let request_url_len: u32 = ${requestUrlLen};
    let allowed_url_len: u32 = ${allowedUrlLen};
    let plain_json_len: u32 = ${plainJsonLen};

    let mut request_url_bounded = [0u8; MAX_URL_LEN];
    let mut allowed_url_bounded = [0u8; MAX_URL_LEN];
    let mut plain_json_bounded = [0u8; MAX_CONTENT_LEN];

    for i in 0..${requestUrlLen} {
        request_url_bounded[i] = request_url_storage[i];
    }
    for i in 0..${allowedUrlLen} {
        allowed_url_bounded[i] = allowed_url_storage[i];
    }
    for i in 0..${plainJsonLen} {
        plain_json_bounded[i] = plain_json_storage[i];
    }

    let request_url = BoundedVec::from_parts(request_url_bounded, request_url_len);
    let allowed_url = BoundedVec::from_parts(allowed_url_bounded, allowed_url_len);
    let plain_json_response = BoundedVec::from_parts(plain_json_bounded, plain_json_len);

    AttestationInput {
        public_key_x: public_key_x_arr,
        public_key_y: public_key_y_arr,
        hash: hash_arr,
        signature: signature_arr,
        request_url,
        allowed_url,
        data_hash: data_hash_arr,
        plain_json_response,
    }
}
`
}

// Generate all functions
let functions = []
for (const debugFile of debugFiles) {
  const debugPath = path.join(debugDir, debugFile)
  const json = JSON.parse(fs.readFileSync(debugPath, "utf8"))
  const testName = debugFile.replace("debug-attestation-", "").replace(".json", "")
  functions.push(generateNoirFunction(testName, json))
}

// Create the complete utils.nr file with necessary imports and struct
const utilsContent = `use crate::{MAX_URL_LEN, MAX_CONTENT_LEN};

pub struct AttestationInput {
    pub public_key_x: [u8; 32],
    pub public_key_y: [u8; 32],
    pub hash: [u8; 32],
    pub signature: [u8; 64],
    pub request_url: BoundedVec<u8, MAX_URL_LEN>,
    pub allowed_url: BoundedVec<u8, MAX_URL_LEN>,
    pub data_hash: [u8; 32],
    pub plain_json_response: BoundedVec<u8, MAX_CONTENT_LEN>,
}

// === ATTESTATION TEST HELPERS (AUTO-GENERATED) ===
${functions.join("\n")}
// === END ATTESTATION TEST HELPERS ===
`

// Ensure the directory exists
const utilsDir = path.dirname(utilsPath)
if (!fs.existsSync(utilsDir)) {
  fs.mkdirSync(utilsDir, { recursive: true })
}

// Write to file
fs.writeFileSync(utilsPath, utilsContent)

console.log(`\n✓ Generated ${functions.length} Noir helper functions in ${utilsPath}`)
console.log("\nGenerated functions:")
debugFiles.forEach((file) => {
  const testName = file.replace("debug-attestation-", "").replace(".json", "")
  console.log(`  - setup_attestation_${testName}()`)
})
