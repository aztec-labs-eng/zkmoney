import { Fr } from "@aztec/foundation/curves/bn254"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { APP_ATTEST_VK_BASE64, PROOF_FIELD_COUNT, VKEY_FIELD_COUNT } from "@obsidion/core/constants"

/** On-chain recursive proof size for app_attest_chain (ObsidionFPC, identity registry, paylink). */
export const CERT_CHAIN_PROOF_FIELD_COUNT = PROOF_FIELD_COUNT

/** UltraHonk vk field count for app_attest_chain. */
export const CERT_CHAIN_VKEY_FIELD_COUNT = VKEY_FIELD_COUNT

/** Matches ObsidionFPC.fee_entrypoint_sponsor_zk — used for selector + approval-hash domain. */
export const SPONSOR_ZK_ENTRYPOINT_SIGNATURE =
  "fee_entrypoint_sponsor_zk([Field;115],[Field;458],Field,Field,Field,Field,[Field;4],u64,u16)"

/** bb.js may emit ~500 fields; on-chain `verify_proof_with_type` expects the first 458. */
export function toOnChainCertChainProof(proof: Fr[]): Fr[] {
  if (proof.length < CERT_CHAIN_PROOF_FIELD_COUNT) {
    throw new Error(
      `cert-chain proof too short: need at least ${CERT_CHAIN_PROOF_FIELD_COUNT}, got ${proof.length}`,
    )
  }
  return proof.slice(0, CERT_CHAIN_PROOF_FIELD_COUNT)
}
const ROOT_KEY_COORDINATE_BYTE_LENGTH = 48

/**
 * Apple App Attest root CA P-384 public key coordinates.
 * Source: Apple App Attest root certificate (apple-appattest.com).
 */
export const APPLE_APP_ATTEST_ROOT_CA_P384_X = new Uint8Array([
  0x45, 0x31, 0xe1, 0x98, 0xb5, 0xb4, 0xec, 0x04, 0xda, 0x15, 0x02, 0x04, 0x57, 0x04, 0xed, 0x4f,
  0x87, 0x72, 0x72, 0xd7, 0x61, 0x35, 0xb2, 0x61, 0x16, 0xcf, 0xc8, 0x8b, 0x61, 0x5d, 0x0a, 0x00,
  0x07, 0x19, 0xba, 0x69, 0x85, 0x8d, 0xfe, 0x77, 0xca, 0xa3, 0xb8, 0x39, 0xe0, 0x20, 0xdd, 0xd6,
])

export const APPLE_APP_ATTEST_ROOT_CA_P384_Y = new Uint8Array([
  0x56, 0x14, 0x14, 0x04, 0x70, 0x28, 0x31, 0xe4, 0x3f, 0x70, 0xb8, 0x8f, 0xd6, 0xc3, 0x94, 0xb6,
  0x08, 0xea, 0x2b, 0xd6, 0xae, 0x61, 0xe9, 0xf5, 0x98, 0xc1, 0x2f, 0x46, 0xaf, 0x52, 0x93, 0x72,
  0x66, 0xe5, 0x7f, 0x14, 0xeb, 0x61, 0xfe, 0xc5, 0x30, 0xf7, 0x14, 0x4f, 0x53, 0x81, 0x2e, 0x35,
])

let _cachedVkeyFields: Fr[] | null = null
let _cachedVkeyHash: Fr | null = null
let _cachedRootCaHash: Fr | null = null

function pack48Bytes(bytes: Uint8Array): [bigint, bigint] {
  if (bytes.length !== ROOT_KEY_COORDINATE_BYTE_LENGTH) {
    throw new Error(`Expected ${ROOT_KEY_COORDINATE_BYTE_LENGTH} bytes, got ${bytes.length}`)
  }

  let hi = 0n
  for (let i = 0; i < 31; i++) {
    hi = hi * 256n + BigInt(bytes[i]!)
  }

  let lo = 0n
  for (let i = 31; i < ROOT_KEY_COORDINATE_BYTE_LENGTH; i++) {
    lo = lo * 256n + BigInt(bytes[i]!)
  }

  return [hi, lo]
}

/**
 * Parse the bundled app_attest_chain verification key into 115 Fr fields.
 */
export function getAppAttestCertChainVkey(): Fr[] {
  if (_cachedVkeyFields) return _cachedVkeyFields
  const vkBuf = Buffer.from(APP_ATTEST_VK_BASE64, "base64")
  const fields: Fr[] = []
  for (let i = 0; i < CERT_CHAIN_VKEY_FIELD_COUNT; i++) {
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
 * This is the initial trusted vkey value passed to the ObsidionFPC constructor.
 */
export async function getAppAttestCertChainVkeyHash(): Promise<Fr> {
  if (_cachedVkeyHash) return _cachedVkeyHash
  const vkey = getAppAttestCertChainVkey()
  _cachedVkeyHash = await poseidon2Hash(vkey)
  return _cachedVkeyHash
}

/**
 * Compute the canonical Apple App Attest root CA hash used by app_attest_chain public inputs.
 */
export async function getAppAttestRootCaHash(): Promise<Fr> {
  if (_cachedRootCaHash) return _cachedRootCaHash
  const [rootXHi, rootXLo] = pack48Bytes(APPLE_APP_ATTEST_ROOT_CA_P384_X)
  const [rootYHi, rootYLo] = pack48Bytes(APPLE_APP_ATTEST_ROOT_CA_P384_Y)
  _cachedRootCaHash = await poseidon2Hash([rootXHi, rootXLo, rootYHi, rootYLo])
  return _cachedRootCaHash
}
