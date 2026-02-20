#!/usr/bin/env node
/**
 * Generate test attestation data for Noir tests
 *
 * Creates attestation structures with ECDSA signatures using a test private key.
 * This avoids using real private data in tests.
 */

import { keccak_256 } from "@noble/hashes/sha3"
import { sha256 } from "@noble/hashes/sha2"
import { secp256k1 } from "@noble/curves/secp256k1"
import { encodePacked } from "../../src/twitter/att_verifier_parsing/src/utils.js"
import type { AttestationData } from "../../src/twitter/att_verifier_parsing/src/types.js"
import { writeFileSync } from "fs"
import { join } from "path"

// Test private key (deterministic for reproducible tests)
const TEST_PRIVATE_KEY = "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef"

interface AttestationFixture {
  public_key_x: number[]
  public_key_y: number[]
  hash: number[]
  signature: number[]
  request_url: number[]
  allowed_url: number[]
  data_hash: number[]
  plain_json_response: number[]
  description: string
}

/**
 * Generate a valid attestation with the given username
 */
export function generateValidAttestation(username: string): AttestationFixture {
  const plainJsonResponse = `"${username}"`
  const plainJsonBytes = new TextEncoder().encode(plainJsonResponse)
  const dataHashBytes = sha256(plainJsonBytes)
  const dataHashHex = Buffer.from(dataHashBytes).toString("hex")

  const requestUrl = "https://api.x.com/1.1/account/settings.json"
  const allowedUrl = "https://api.x.com"

  // TODO: We should add this as message sender
  const attestationData: AttestationData = {
    recipient: "0x0000000000000000000000000000000000000000",
    request: {
      url: requestUrl,
      header: "",
      method: "GET",
      body: "",
    },
    responseResolves: {
      oneUrlResponseResolve: [
        {
          keyName: "screen_name",
          parseType: "",
          parsePath: "$.screen_name",
        },
      ],
    },
    data: `{"SHA256($.screen_name)":"${dataHashHex}"}`,
    attConditions: '[{"op":"SHA256","field":"$.screen_name"}]',
    timestamp: Date.now(),
    additionParams: '{"algorithmType":"proxytls"}',
  }

  // Pack and hash the attestation data
  const packedData = encodePacked(attestationData)
  const msgHash = keccak_256(new Uint8Array(packedData))

  // Sign with test private key
  const privKey = BigInt(TEST_PRIVATE_KEY)
  const signature = secp256k1.sign(msgHash, privKey)

  // Recover public key
  const pubKey = secp256k1.getPublicKey(privKey, false) // uncompressed
  if (pubKey[0] !== 0x04) {
    throw new Error("Expected uncompressed public key format")
  }

  const publicKeyX = Array.from(pubKey.slice(1, 33))
  const publicKeyY = Array.from(pubKey.slice(33, 65))

  // Get compact signature (r || s, 64 bytes)
  const compactSig = signature.toCompactRawBytes()

  return {
    public_key_x: publicKeyX,
    public_key_y: publicKeyY,
    hash: Array.from(msgHash),
    signature: Array.from(compactSig),
    request_url: Array.from(new TextEncoder().encode(requestUrl)),
    allowed_url: Array.from(new TextEncoder().encode(allowedUrl)),
    data_hash: Array.from(dataHashBytes),
    plain_json_response: Array.from(plainJsonBytes),
    description: `Valid attestation for username: ${username}`,
  }
}

/**
 * Generate attestation with invalid signature (corrupted bytes)
 */
export function generateInvalidSignatureAttestation(username: string): AttestationFixture {
  const valid = generateValidAttestation(username)

  // Corrupt the signature by flipping some bits
  const corruptedSignature = [...valid.signature]
  corruptedSignature[0] ^= 0xff
  corruptedSignature[31] ^= 0xff

  return {
    ...valid,
    signature: corruptedSignature,
    description: "Invalid signature (corrupted bytes)",
  }
}

/**
 * Generate attestation with wrong public key
 */
export function generateWrongPublicKeyAttestation(username: string): AttestationFixture {
  const valid = generateValidAttestation(username)

  // Generate a different public key
  const wrongPrivKey = BigInt("0xfedcba0987654321fedcba0987654321fedcba0987654321fedcba0987654321")
  const wrongPubKey = secp256k1.getPublicKey(wrongPrivKey, false)

  if (wrongPubKey[0] !== 0x04) {
    throw new Error("Expected uncompressed public key format")
  }

  return {
    ...valid,
    public_key_x: Array.from(wrongPubKey.slice(1, 33)),
    public_key_y: Array.from(wrongPubKey.slice(33, 65)),
    description: "Wrong public key",
  }
}

/**
 * Generate attestation where request_url doesn't start with allowed_url
 */
export function generateUrlMismatchAttestation(username: string): AttestationFixture {
  const valid = generateValidAttestation(username)

  // Use a completely different URL
  const wrongRequestUrl = "https://api.twitter.com/1.1/account/settings.json"

  return {
    ...valid,
    request_url: Array.from(new TextEncoder().encode(wrongRequestUrl)),
    description: "Request URL doesn't start with allowed URL",
  }
}

/**
 * Generate attestation where data_hash doesn't match plain_json_response
 */
export function generateDataHashMismatchAttestation(username: string): AttestationFixture {
  const valid = generateValidAttestation(username)

  // Use a different plain JSON response
  const wrongPlainJson = `"different_user"`

  return {
    ...valid,
    plain_json_response: Array.from(new TextEncoder().encode(wrongPlainJson)),
    description: "Data hash doesn't match plain JSON response",
  }
}

/**
 * Generate attestation where allowed_url appears in request_url but not at position 0
 */
export function generateUrlPositionNonzeroAttestation(username: string): AttestationFixture {
  const valid = generateValidAttestation(username)

  // Prepend some text so allowed_url appears at non-zero position
  const requestUrl = "https://api.x.com/1.1/account/settings.json"
  const wrongRequestUrl = `https://evil.com/redirect?url=${requestUrl}`

  return {
    ...valid,
    request_url: Array.from(new TextEncoder().encode(wrongRequestUrl)),
    description: "Allowed URL appears at non-zero position in request URL",
  }
}

/**
 * Generate all attestation test fixtures
 */
export async function generateAllAttestationFixtures() {
  const testUsername = "test_user_123"
  const outputDir = join(process.cwd(), "test", "twitter")

  const fixtures: Record<string, AttestationFixture> = {
    valid: generateValidAttestation(testUsername),
    invalid_signature: generateInvalidSignatureAttestation(testUsername),
    wrong_public_key: generateWrongPublicKeyAttestation(testUsername),
    url_mismatch: generateUrlMismatchAttestation(testUsername),
    data_hash_mismatch: generateDataHashMismatchAttestation(testUsername),
    url_position_nonzero: generateUrlPositionNonzeroAttestation(testUsername),
  }

  for (const [name, fixture] of Object.entries(fixtures)) {
    const filename = `debug-attestation-${name}.json`
    const filepath = join(outputDir, filename)

    writeFileSync(filepath, JSON.stringify(fixture, null, 2))
    console.log(`✓ Generated: ${filename}`)
    console.log(`  ${fixture.description}`)
  }
}
