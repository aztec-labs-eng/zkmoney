/**
 * Loads the compiled cert-chain circuit manifest and verification key for the
 * current platform (iOS: app_attest_chain, Android: app_attest_chain_android).
 * Bundled via Metro — the JSON is included in the app binary.
 */

import { Platform } from "react-native"
import { Fr } from "@aztec/aztec.js/fields"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import type { Fieldable } from "@aztec/foundation/serialize"
import { APP_ATTEST_ANDROID_VK_BASE64, APP_ATTEST_VK_BASE64 } from "@obsidion/core/constants"
import type { PackagedCircuit } from "../../../modules/noir-prover"

// Metro bundles these JSONs at build time (~10MB each)
import iosCircuitManifest from "../../../../../contracts/src/artifacts/target/app_attest_chain/app_attest_chain.json"
import androidCircuitManifest from "../../../../../contracts/src/artifacts/target/app_attest_chain_android/app_attest_chain_android.json"

const IS_ANDROID = Platform.OS === "android"
const VK_BASE64 = IS_ANDROID ? APP_ATTEST_ANDROID_VK_BASE64 : APP_ATTEST_VK_BASE64

/** False until the platform's cert-chain VK has been generated and bundled. */
export function isAppAttestCircuitAvailable(): boolean {
  return VK_BASE64.length > 0
}

function requireVkBase64(): string {
  if (!VK_BASE64) {
    throw new Error(
      IS_ANDROID
        ? "Android cert-chain VK not generated (APP_ATTEST_ANDROID_VK_BASE64 is empty)"
        : "iOS cert-chain VK not generated (APP_ATTEST_VK_BASE64 is empty)",
    )
  }
  return VK_BASE64
}

/**
 * Get the compiled cert-chain circuit manifest for the current platform.
 */
export function getAppAttestCircuitManifest(): PackagedCircuit {
  return (IS_ANDROID ? androidCircuitManifest : iosCircuitManifest) as PackagedCircuit
}

let _cachedVkeyFields: Fr[] | null = null

/**
 * Get the verification key as 115 Fr fields (parsed from bundled base64).
 */
export function getAppAttestVkey(): Fr[] {
  if (_cachedVkeyFields) return _cachedVkeyFields

  const vkBuf = Buffer.from(requireVkBase64(), "base64")
  const fields: Fr[] = []
  for (let i = 0; i < 115; i++) {
    fields.push(Fr.fromBuffer(Buffer.from(vkBuf.subarray(i * 32, (i + 1) * 32))))
  }
  _cachedVkeyFields = fields
  return fields
}

/**
 * Get the base64-encoded verification key for passing to NoirModule.generateProof().
 */
export function getAppAttestVkBase64(): string {
  return requireVkBase64()
}

let _cachedVkeyHashHex: string | null = null

/**
 * Memoized Poseidon2 hash of the bundled cert-chain VK fields, returned as
 * lowercase 0x-prefixed hex. Sponsor-ZK uses this for cache-invalidation —
 * a stored cache whose `vkeyHash` does not match the current value triggers
 * silent clear + re-enrollment.
 *
 * Replaces the prior hand-maintained EXPECTED_APP_ATTEST_VKEY_HASH constant.
 * Derives from the same fields the mobile prover bundles, so it cannot drift.
 */
export async function computeAppAttestVkeyHash(): Promise<string> {
  if (_cachedVkeyHashHex !== null) return _cachedVkeyHashHex
  const fields = getAppAttestVkey()
  const fr = await poseidon2Hash(fields as unknown as Fieldable[])
  _cachedVkeyHashHex = "0x" + fr.toBuffer().toString("hex")
  return _cachedVkeyHashHex
}
