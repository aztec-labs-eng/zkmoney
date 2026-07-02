import { Fr } from "@aztec/foundation/curves/bn254"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { APP_ATTEST_ANDROID_VK_BASE64 } from "@obsidion/core/constants"

const VKEY_FIELD_COUNT = 115
const ROOT_MODULUS_BYTE_LENGTH = 512

/**
 * Google Hardware Attestation Root RSA-4096 modulus (e = 65537), extracted
 * from the published root certificate at
 * https://developer.android.com/privacy-and-security/security-key-attestation#root_certificate
 * (serial 0xf1c172a699eaf51d; all four published RSA roots share this key).
 */
export const GOOGLE_ATTESTATION_ROOT_RSA_MODULUS_B64 =
  "r7bHgiuxpwHsK7Qui8xUFmOr75gvMsd/dTEDDJdSSxtf6An7xyqpRR90PL2abxM1dEqlXnf2tqw1Ne4Xwl5jlRfdnJLmN0pTy/4lj4/7tv0Sk3iiKkypnEUtR6WfMgH0QZfKHM1+di+y9TFRtv6y//0rb+T+W8a9nsNL/ggjnar86461qO0rOs2cXjp3kOG1FEJ5MVmFmBGtnrKpa73XpXyTqRxB/M0n1n/W9nGqC4FSYa04T6N5RIZGBN2z2MT5IKGbFlbC8UrW0DxW7AYImQQcHtGl/m00QLVWutHQoVJYnFPlXTcHYvASLu+RhhsbDmxMgJJ0mcDpvsC4PjvB+TxywElgS70vE0XmLD+OJtvsBslHZvPBKCOdT0MS+tgSOIfga+z1Z1g7+DVagf7quvmag8jfPioyKvxnK/EgsTUVi2ghzq8wm27ud/mIM7AY2qEORR8Go3TVB4HzWQgpZrt3i5MIlCaY504LzSRiigHCzAPlHws+W0rB5N+er5/2pJKnfBSDiCiFAVtCLOZ7gLiMm0jhO2B6tUXHI/+MRPjy02i59lINMRRev56GKtcd9qO/0kUJWdZTdA2XoS82ixPvZtXQpUpuL12ab+9EaDK8Z4RHJYYfCT3Q5vNAXaiWQ+8PTWm2QgBR/bkwSWc+NpUFgNPN9PvQi8WEg5UmAGM="

let _cachedVkeyFields: Fr[] | null = null
let _cachedVkeyHash: Fr | null = null
let _cachedRootCaHash: Fr | null = null

/** Mirrors the circuit's hash_root_modulus: 512 bytes → 17 big-endian 31-byte-chunk Fields. */
function packRootModulus(modulus: Uint8Array): bigint[] {
  if (modulus.length !== ROOT_MODULUS_BYTE_LENGTH) {
    throw new Error(`Expected ${ROOT_MODULUS_BYTE_LENGTH} modulus bytes, got ${modulus.length}`)
  }
  const fields: bigint[] = []
  for (let i = 0; i < 17; i++) {
    let chunk = 0n
    for (let j = 0; j < 31; j++) {
      const idx = i * 31 + j
      if (idx < ROOT_MODULUS_BYTE_LENGTH) {
        chunk = chunk * 256n + BigInt(modulus[idx]!)
      }
    }
    fields.push(chunk)
  }
  return fields
}

/**
 * Parse the bundled app_attest_chain_android verification key into 115 Fr fields.
 * Throws when the VK constant has not been generated yet.
 */
export function getAppAttestAndroidCertChainVkey(): Fr[] {
  if (_cachedVkeyFields) return _cachedVkeyFields
  if (!APP_ATTEST_ANDROID_VK_BASE64) {
    throw new Error(
      "APP_ATTEST_ANDROID_VK_BASE64 is empty — run `pnpm build-contracts -c app_attest_chain_android`",
    )
  }
  const vkBuf = Buffer.from(APP_ATTEST_ANDROID_VK_BASE64, "base64")
  const fields: Fr[] = []
  for (let i = 0; i < VKEY_FIELD_COUNT; i++) {
    fields.push(Fr.fromBuffer(Buffer.from(vkBuf.subarray(i * 32, (i + 1) * 32))))
  }
  _cachedVkeyFields = fields
  return fields
}

export function getAppAttestAndroidCertChainVkBase64(): string {
  return APP_ATTEST_ANDROID_VK_BASE64
}

/**
 * Poseidon2 hash of the Android cert chain verification key — the value the
 * ObsidionFPC admin trusts via `trust_vkey`.
 */
export async function getAppAttestAndroidCertChainVkeyHash(): Promise<Fr> {
  if (_cachedVkeyHash) return _cachedVkeyHash
  _cachedVkeyHash = await poseidon2Hash(getAppAttestAndroidCertChainVkey())
  return _cachedVkeyHash
}

/**
 * Canonical Google attestation root hash used by app_attest_chain_android
 * public inputs — the value the ObsidionFPC admin trusts via `trust_root_ca`.
 */
export async function getAppAttestAndroidRootCaHash(): Promise<Fr> {
  if (_cachedRootCaHash) return _cachedRootCaHash
  const modulus = Uint8Array.from(Buffer.from(GOOGLE_ATTESTATION_ROOT_RSA_MODULUS_B64, "base64"))
  _cachedRootCaHash = await poseidon2Hash(packRootModulus(modulus))
  return _cachedRootCaHash
}
