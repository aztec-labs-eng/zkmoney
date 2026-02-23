import { keccak_256 } from "@noble/hashes/sha3"
import {
  encodePacked,
  parseSignature,
  recoverPublicKey,
  parseRequestUrls,
  parseAllowedUrls,
  parseDataHashes,
  parsePlainJsonResponses,
} from "./utils.js"
import type { AttestationFile, ParseConfig, ParsedHashingData } from "./types.js"
import assert from "assert"

/**
 * Parses attestation data for the hashing verification case.
 *
 * @param attestationData - The attestation file data
 * @param config - Configuration for parsing
 * @returns Parsed hashing data ready for verification
 */
export function parseHashingData(
  attestationData: AttestationFile,
  config: ParseConfig,
): ParsedHashingData {
  // Handle both array and object structures for public_data
  const publicData = Array.isArray(attestationData.public_data)
    ? attestationData.public_data[0]
    : attestationData.public_data

  assert(publicData, "Public data is undefined")

  // Handle both array and object structures for private_data
  const privateData = Array.isArray(attestationData.private_data)
    ? attestationData.private_data[0]
    : attestationData.private_data

  assert(privateData, "Private data is undefined")

  // Step 1: Encode and hash the attestation
  const packedArr = encodePacked(publicData.attestation)
  const msgHash = keccak_256(new Uint8Array(packedArr))
  const hash = Array.from(msgHash)

  // Step 2: Parse signature and recover public key
  const { sig, compactBytes } = parseSignature(publicData.signature)
  const pubKey = recoverPublicKey(sig, msgHash)

  // Step 3: Parse URLs
  const requestUrls = parseRequestUrls(publicData.attestation.request, config.maxResponseNum)
  const allowedUrls = parseAllowedUrls(config.allowedUrls)

  // Step 4: Parse data hashes
  const dataHashes = parseDataHashes(publicData.attestation.data, config.maxResponseNum)

  // Step 5: Parse plain JSON responses
  const plainJsonResponses = parsePlainJsonResponses(privateData, config.maxResponseNum)

  // Step 6: Parse attestation data
  const attDataParsed = JSON.parse(publicData.attestation.data)

  if (!config.grumpkinBatchSize) {
    throw new Error(
      "grumpkinBatchSize is required for commitment-based parsing. Use parseHashingData for hash-based attestations.",
    )
  }

  // Generate random ID
  const id = Math.floor(Math.random() * 9999999999)

  return {
    publicKeyX: pubKey.x,
    publicKeyY: pubKey.y,
    hash,
    signature: compactBytes,
    requestUrls,
    allowedUrls,
    dataHashes,
    plainJsonResponses,
    id, // this is for the event, is it needed?
    attestationData: attDataParsed,
  }
}

// Re-export everything from other modules
export * from "./types.js"
export * from "./utils.js"
