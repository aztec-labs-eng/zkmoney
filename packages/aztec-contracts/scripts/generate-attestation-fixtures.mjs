#!/usr/bin/env node
/**
 * Generate all attestation test fixtures
 *
 * This script creates attestation fixtures with ECDSA signatures for testing:
 * - Valid attestation (happy path)
 * - Invalid signature
 * - Wrong public key
 * - URL mismatch
 * - Data hash mismatch
 * - URL at wrong position
 *
 * The fixtures are written to test/twitter/debug-attestation-*.json
 *
 * Usage (from packages/aztec-contracts): node scripts/generate-attestation-fixtures.mjs
 */

import { generateAllAttestationFixtures } from "../test/utils/attestationGenerator.ts"

console.log("Generating attestation test fixtures...")
console.log("=".repeat(60))

try {
  await generateAllAttestationFixtures()
  console.log("\n" + "=".repeat(60))
  console.log("✓ Success! All attestation fixtures generated.")
  console.log("\nNext steps:")
  console.log("1. Run: node scripts/sync-attestation-to-noir.mjs")
  console.log("2. Run: cd contracts/libs/att_verifier_lib && aztec test")
} catch (error) {
  console.error("\n✗ Error generating fixtures:", error)
  process.exit(1)
}
