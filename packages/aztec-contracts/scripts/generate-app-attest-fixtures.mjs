#!/usr/bin/env node
/**
 * Generate App Attest FPC test fixtures with Schnorr signatures over Grumpkin.
 *
 * Creates 7 fixture files in test/app-attest/debug-app-attest-*.json
 *
 * Usage (from packages/aztec-contracts): npx tsx scripts/generate-app-attest-fixtures.mjs
 */

import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { Fr } from "@aztec/aztec.js/fields"
import { createHash } from "crypto"
import { writeFileSync, mkdirSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, "..")
const outputDir = join(root, "test", "app-attest")

mkdirSync(outputDir, { recursive: true })

const DOM_SEP_APP_ATTEST_APPROVAL = 0xa5ab8191

// Deterministic test private key (32 bytes for Grumpkin scalar)
const BACKEND_PRIVATE_KEY_BYTES = Buffer.from([
  0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
  0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
])

// A different private key for the "wrong key" test case (must be < field modulus)
const WRONG_PRIVATE_KEY_BYTES = Buffer.from([
  0x05, 0xdc, 0xba, 0x09, 0x87, 0x65, 0x43, 0x21, 0x05, 0xdc, 0xba, 0x09, 0x87, 0x65, 0x43, 0x21,
  0x05, 0xdc, 0xba, 0x09, 0x87, 0x65, 0x43, 0x21, 0x05, 0xdc, 0xba, 0x09, 0x87, 0x65, 0x43, 0x21,
])

/**
 * Compute Poseidon2 hash of approval fields, returns 32-byte BE buffer.
 * Must match lib.nr's verify_app_attest_approval.
 */
async function computeApprovalHash(validUntil, txIndex, userIdHash, tpkMHash) {
  const uidField = Fr.fromBufferReduce(Buffer.from(userIdHash))
  const tpkField = Fr.fromBufferReduce(Buffer.from(tpkMHash))

  const hashFr = await poseidon2HashWithSeparator(
    [BigInt(validUntil), BigInt(txIndex), uidField, tpkField],
    DOM_SEP_APP_ATTEST_APPROVAL,
  )

  return hashFr.toBuffer()
}

/**
 * Generate a fixture with given parameters, signing with the provided private key
 */
async function generateFixture(schnorr, privateKey, pubKey, validUntil, txIndex, userIdHash, tpkMHash, description) {
  const hash = await computeApprovalHash(validUntil, txIndex, userIdHash, tpkMHash)

  // Sign the 32-byte hash with Schnorr
  const signature = await schnorr.constructSignature(hash, privateKey)
  const sigBytes = signature.toBuffer()

  // Extract public key x,y as Field hex strings
  // Point.toBuffer() returns 64 bytes: x (32 bytes) || y (32 bytes)
  const pubKeyBuf = pubKey.toBuffer()
  const pubKeyX = Array.from(pubKeyBuf.subarray(0, 32))
  const pubKeyY = Array.from(pubKeyBuf.subarray(32, 64))

  return {
    backend_pub_key_x: pubKeyX,
    backend_pub_key_y: pubKeyY,
    signature: Array.from(sigBytes),
    valid_until: validUntil,
    tx_index: txIndex,
    user_id_hash: Array.from(userIdHash),
    tpk_m_hash: Array.from(tpkMHash),
    hash: Array.from(hash),
    description,
  }
}

async function main() {
  const schnorr = new Schnorr()

  // Generate backend keypair
  const backendPrivKey = GrumpkinScalar.fromBuffer(BACKEND_PRIVATE_KEY_BYTES)
  const backendPubKey = await schnorr.computePublicKey(backendPrivKey)

  // Generate wrong keypair
  const wrongPrivKey = GrumpkinScalar.fromBuffer(WRONG_PRIVATE_KEY_BYTES)
  const wrongPubKey = await schnorr.computePublicKey(wrongPrivKey)

  // Fixed user ID hash: SHA256("test-device-001")
  const userIdHash = createHash("sha256").update("test-device-001").digest()

  // Fixed tpk_m_hash: SHA256("test-tpk-m-hash") -- stands in for Poseidon2(tpkM.x, tpkM.y)
  const tpkMHash = createHash("sha256").update("test-tpk-m-hash").digest()

  const fixtures = {}

  // Use a far-future Unix timestamp for test fixtures
  const TEST_VALID_UNTIL = 1773100800 // 2026-03-08T00:00:00Z

  // 1. Valid happy path
  fixtures["valid"] = await generateFixture(
    schnorr, backendPrivKey, backendPubKey,
    TEST_VALID_UNTIL, 0, userIdHash, tpkMHash,
    "Valid happy path: valid_until=1773100800, tx_index=0"
  )

  // 2. Valid mid-index
  fixtures["valid_mid_index"] = await generateFixture(
    schnorr, backendPrivKey, backendPubKey,
    TEST_VALID_UNTIL, 10, userIdHash, tpkMHash,
    "Valid mid-index: tx_index=10"
  )

  // 3. Index at limit (MAX-1 = 19, should pass)
  fixtures["index_at_limit"] = await generateFixture(
    schnorr, backendPrivKey, backendPubKey,
    TEST_VALID_UNTIL, 19, userIdHash, tpkMHash,
    "Index at limit: tx_index=19 (MAX_DAILY_TX - 1, should pass)"
  )

  // 4. Index over limit (tx_index=20, should fail)
  fixtures["index_over_limit"] = await generateFixture(
    schnorr, backendPrivKey, backendPubKey,
    TEST_VALID_UNTIL, 20, userIdHash, tpkMHash,
    "Index over limit: tx_index=20 (should fail: exceeds daily limit)"
  )

  // 5. Wrong key -- valid sig but verified against wrong pubkey
  // Sign with the correct key but provide wrong pubkey
  const wrongKeyFixture = await generateFixture(
    schnorr, backendPrivKey, backendPubKey,
    TEST_VALID_UNTIL, 0, userIdHash, tpkMHash,
    "Wrong key: valid signature but wrong backend pubkey (should fail)"
  )
  // Replace pubkey with wrong one
  const wrongPubKeyBuf = wrongPubKey.toBuffer()
  wrongKeyFixture.backend_pub_key_x = Array.from(wrongPubKeyBuf.subarray(0, 32))
  wrongKeyFixture.backend_pub_key_y = Array.from(wrongPubKeyBuf.subarray(32, 64))
  fixtures["wrong_key"] = wrongKeyFixture

  // 6. Tampered date -- sig for valid_until=1773100800, but pass valid_until=1773100900
  const TAMPERED_VALID_UNTIL = TEST_VALID_UNTIL + 100
  const tamperedDateFixture = await generateFixture(
    schnorr, backendPrivKey, backendPubKey,
    TEST_VALID_UNTIL, 0, userIdHash, tpkMHash,
    "Tampered valid_until: signed valid_until=1773100800, passed valid_until=1773100900 (should fail)"
  )
  tamperedDateFixture.valid_until = TAMPERED_VALID_UNTIL // Tamper the valid_until
  const tamperedDateHash = await computeApprovalHash(TAMPERED_VALID_UNTIL, 0, userIdHash, tpkMHash)
  tamperedDateFixture.hash = Array.from(tamperedDateHash)
  fixtures["tampered_date"] = tamperedDateFixture

  // 7. Tampered index -- sig for index 5, but pass index 0
  const tamperedIndexFixture = await generateFixture(
    schnorr, backendPrivKey, backendPubKey,
    TEST_VALID_UNTIL, 5, userIdHash, tpkMHash,
    "Tampered index: signed tx_index=5, passed tx_index=0 (should fail)"
  )
  tamperedIndexFixture.tx_index = 0 // Tamper the index
  const tamperedIndexHash = await computeApprovalHash(TEST_VALID_UNTIL, 0, userIdHash, tpkMHash)
  tamperedIndexFixture.hash = Array.from(tamperedIndexHash)
  fixtures["tampered_index"] = tamperedIndexFixture

  // Write all fixtures
  for (const [name, fixture] of Object.entries(fixtures)) {
    const filename = `debug-app-attest-${name}.json`
    const filepath = join(outputDir, filename)
    writeFileSync(filepath, JSON.stringify(fixture, null, 2))
    console.log(`  ${filename} -- ${fixture.description}`)
  }

  console.log(`\nGenerated ${Object.keys(fixtures).length} fixtures in ${outputDir}`)
}

console.log("Generating App Attest FPC test fixtures...")
console.log("=".repeat(60))

try {
  await main()
  console.log("\n" + "=".repeat(60))
  console.log("Success! All App Attest fixtures generated.")
  console.log("\nNext steps:")
  console.log("1. Run: npx tsx scripts/sync-app-attest-to-noir.mjs")
  console.log("2. Run: cd contracts/libs/app_attest_lib && nargo test")
} catch (error) {
  console.error("\nError generating fixtures:", error)
  process.exit(1)
}
