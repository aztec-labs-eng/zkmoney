/**
 * Loads the compiled app_attest_chain circuit manifest and verification key.
 * Only the v4 manifest is bundled — see getAppAttestCircuitManifest.
 */

import { Fr } from "@aztec/aztec.js/fields"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import type { Fieldable } from "@aztec/foundation/serialize"
import { APP_ATTEST_VK_BASE64 as APP_ATTEST_VK_BASE64_V5 } from "@obsidion/core/constants"
import { canonicalGenerationStack } from "@obsidion/front-core"
import type { PackagedCircuit } from "../../../modules/noir-prover"

// The compiled circuit's bytecode + its VK are version-bearing: noir compiles a
// different VK size per version (v4 4064 / v5 4576), and the honk prover runs on
// the seamed bb (BBRNV4 on a v4-canonical device), so a manifest and VK that do
// not match the canonical generation fail with a size mismatch. Only the frozen
// v4 manifest ships: app_attest_chain is excluded from the default contract
// build, so no v5 manifest is produced. The v4 VK is the v4 snapshot core's
// constant (its dist/constants module is import-safe — pure literals, no deps).
import circuitManifestV4 from "../../../../generations/v4/contracts/src/artifacts/target/app_attest_chain/app_attest_chain.json"
import { APP_ATTEST_VK_BASE64 as APP_ATTEST_VK_BASE64_V4 } from "../../../../generations/v4/core/dist/constants/index.js"

/**
 * Get the compiled app_attest_chain circuit manifest for the canonical generation.
 *
 * Throws on v5: the circuit is excluded from the default contract build, so no v5 manifest is
 * bundled. Callers treat this as "App Attest enrollment unavailable" — which it is, since the
 * ObsidionFPC fee path it feeds is not deployed either.
 */
export function getAppAttestCircuitManifest(): PackagedCircuit {
  if (canonicalGenerationStack() !== "v4") {
    throw new Error(
      "App Attest circuit is not bundled for v5 — app_attest_chain is excluded from the default " +
        "contract build",
    )
  }
  return circuitManifestV4 as PackagedCircuit
}

function appAttestVkBase64(): string {
  return canonicalGenerationStack() === "v4" ? APP_ATTEST_VK_BASE64_V4 : APP_ATTEST_VK_BASE64_V5
}

let _cachedVkeyFields: Fr[] | null = null

/**
 * Get the verification key as 115 Fr fields (parsed from bundled base64).
 */
export function getAppAttestVkey(): Fr[] {
  if (_cachedVkeyFields) return _cachedVkeyFields

  const vkBuf = Buffer.from(appAttestVkBase64(), "base64")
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
  return appAttestVkBase64()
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
