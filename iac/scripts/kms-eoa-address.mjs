#!/usr/bin/env node
/**
 * kms-eoa-address.mjs — derive the Ethereum address of a KMS-backed EOA.
 *
 * Usage:
 *   node iac/scripts/kms-eoa-address.mjs <key-arn-or-id> [--public-key]
 *
 * Run after `terraform apply` creates a kms-signing-key. Tells you which
 * Ethereum address to fund and which address on-chain contracts (e.g. the
 * ENS resolver's signer allowlist) need to recognize. --public-key prints the
 * uncompressed public key (0x04 || X || Y) instead, for the ClaimFPC seeds.
 *
 * Reads:
 *   AWS_REGION (env, falls back to the key ARN's region, else eu-west-2)
 *   AWS credentials via the standard SDK chain (profile, env, SSO, IMDS).
 */

import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"

const require = createRequire(new URL("../../packages/backend/account-service/package.json", import.meta.url))
const { keccak256, toHex } = require("viem")

const [keyId, option, ...extra] = process.argv.slice(2)
if (!keyId || extra.length > 0 || (option !== undefined && option !== "--public-key")) {
  console.error("Usage: kms-eoa-address.mjs <kms-key-arn-or-id> [--public-key]")
  process.exit(1)
}

const arnRegion = /^arn:aws:kms:([a-z0-9-]+):/.exec(keyId)?.[1]
const region = process.env.AWS_REGION ?? arnRegion ?? "eu-west-2"

// Pull the public key via the AWS CLI rather than wire up the SDK + auth chain
// for one call. The CLI uses the same credential resolution.
let json
try {
  const out = execFileSync(
    "aws",
    ["kms", "get-public-key", "--key-id", keyId, "--region", region, "--output", "json"],
    { stdio: ["ignore", "pipe", "inherit"] },
  )
  json = JSON.parse(out.toString())
} catch (err) {
  console.error("aws kms get-public-key failed:", err instanceof Error ? err.message : err)
  process.exit(1)
}

if (!json.PublicKey) {
  console.error("KMS response missing PublicKey field")
  process.exit(1)
}

// PublicKey is base64-encoded DER (SubjectPublicKeyInfo). For ECC_SECG_P256K1
// the structure is fixed: a 23-byte algorithm-identifier prefix, then a
// BIT STRING containing 0x04 (uncompressed-point indicator) followed by
// 32 bytes X and 32 bytes Y. Total 88 bytes; the raw 64-byte (X || Y) public
// key occupies the last 64 bytes.
const spki = Buffer.from(json.PublicKey, "base64")
if (spki.length < 65) {
  console.error(`Unexpected SPKI length ${spki.length}; expected ≥65 bytes`)
  process.exit(1)
}

// Sanity-check the uncompressed-point marker.
const marker = spki[spki.length - 65]
if (marker !== 0x04) {
  console.error(
    `Expected 0x04 uncompressed-point marker at offset -65, got 0x${marker.toString(16)}`,
  )
  process.exit(1)
}

const xy = spki.subarray(spki.length - 64) // 64 bytes: X || Y
const hash = keccak256(toHex(xy))
const address = "0x" + hash.slice(-40) // last 20 bytes (40 hex chars)

console.log(option === "--public-key" ? toHex(spki.subarray(spki.length - 65)) : address)
