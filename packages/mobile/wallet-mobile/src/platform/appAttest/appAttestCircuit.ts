/**
 * Loads the compiled app_attest_chain circuit manifest and verification key.
 * Bundled via Metro — the JSON is included in the app binary.
 */

import { Fr } from "@aztec/aztec.js/fields"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import type { Fieldable } from "@aztec/foundation/serialize"
import { APP_ATTEST_VK_BASE64 } from "@obsidion/core/constants"
import type { PackagedCircuit } from "../../../modules/noir-prover"

// Metro bundles this JSON at build time (~10MB)
import circuitManifest from "../../../../../contracts/src/artifacts/target/app_attest_chain/app_attest_chain.json"

/**
 * Get the compiled app_attest_chain circuit manifest.
 */
export function getAppAttestCircuitManifest(): PackagedCircuit {
  return circuitManifest as PackagedCircuit
}

let _cachedVkeyFields: Fr[] | null = null

/**
 * Get the verification key as 115 Fr fields (parsed from bundled base64).
 */
export function getAppAttestVkey(): Fr[] {
  if (_cachedVkeyFields) return _cachedVkeyFields

  const vkBuf = Buffer.from(APP_ATTEST_VK_BASE64, "base64")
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
  return APP_ATTEST_VK_BASE64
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
