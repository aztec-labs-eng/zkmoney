import { Fr } from "@aztec/foundation/curves/bn254"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { APP_ATTEST_VK_BASE64 } from "@obsidion/core/constants"

const VKEY_FIELD_COUNT = 115

let _cachedVkeyFields: Fr[] | null = null
let _cachedVkeyHash: Fr | null = null

/**
 * Parse the bundled app_attest_chain verification key into 115 Fr fields.
 */
export function getAppAttestCertChainVkey(): Fr[] {
  if (_cachedVkeyFields) return _cachedVkeyFields
  const vkBuf = Buffer.from(APP_ATTEST_VK_BASE64, "base64")
  const fields: Fr[] = []
  for (let i = 0; i < VKEY_FIELD_COUNT; i++) {
    fields.push(Fr.fromBuffer(Buffer.from(vkBuf.subarray(i * 32, (i + 1) * 32))))
  }
  _cachedVkeyFields = fields
  return fields
}

/**
 * Get the base64-encoded verification key string.
 */
export function getAppAttestCertChainVkBase64(): string {
  return APP_ATTEST_VK_BASE64
}

/**
 * Compute the Poseidon2 hash of the cert chain verification key.
 * This is the value that must be passed to the ObsidionFPC constructor.
 */
export async function getAppAttestCertChainVkeyHash(): Promise<Fr> {
  if (_cachedVkeyHash) return _cachedVkeyHash
  const vkey = getAppAttestCertChainVkey()
  _cachedVkeyHash = await poseidon2Hash(vkey)
  return _cachedVkeyHash
}
