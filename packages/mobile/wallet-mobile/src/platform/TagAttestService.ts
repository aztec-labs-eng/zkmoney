/**
 * TagAttestService — Manages App Attest keys for tag operations (ENS gateway).
 *
 * Distinct from AppAttestService which handles ZK sponsor enrollment.
 * This service handles:
 *   - One-time key generation + attestation during account creation
 *   - Per-operation assertion generation for tag register/update/claim
 *
 * All operations are non-fatal — tag operations work without attestation,
 * just with weaker anti-abuse protection.
 */

import { sha256 } from "@aztec/foundation/crypto/sha256"
import { AppAttest } from "../../modules/app-attest"
import { AppAttestStorage } from "./appAttest/AppAttestStorage"
import { asyncStorageAdapter } from "./adapters/AsyncStorageAdapter"

export class TagAttestService {
  /**
   * Generate an App Attest key, attest it with the L2 address, and register
   * it with the ENS gateway anchored to the taggingPublicKey (immutable identity).
   *
   * The clientDataHash binds (l2Address, taggingPublicKey) together so
   * the Apple attestation itself proves the identity binding.
   * Called once during account creation.
   */
  async attestForAccount(
    l2Address: string,
    taggingPublicKey: string,
    gatewayUrl: string,
  ): Promise<void> {
    if (!AppAttest.isSupported()) return

    const keyId = await AppAttest.generateKey()
    const hashBytes = sha256(Buffer.from(`${l2Address}:${taggingPublicKey}`, "utf-8"))
    const clientDataHash = Buffer.from(hashBytes).toString("base64")
    const attestation = await AppAttest.attestKey(keyId, clientDataHash)

    const res = await fetch(`${gatewayUrl}/attest-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keyId, attestation, l2Address, taggingPublicKey }),
    })

    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }))
      throw new Error(`Attest key failed (${res.status}): ${body.error || res.statusText}`)
    }

    await AppAttestStorage.get(asyncStorageAdapter).saveTagKeyId(keyId)
  }

  /**
   * Generate an App Attest assertion for a tag operation (register, update, claim).
   * Returns undefined values if attestation is unavailable or fails.
   *
   * @param clientDataHash - The message hash for the tag operation (raw bytes)
   */
  async generateTagAssertion(clientDataHash: Buffer): Promise<{
    attestAssertion?: string
    attestKeyId?: string
  }> {
    if (!AppAttest.isSupported()) return {}

    const keyId = await AppAttestStorage.get(asyncStorageAdapter).getTagKeyId()
    if (!keyId) return {}

    const hashB64 = clientDataHash.toString("base64")
    const assertion = await AppAttest.generateAssertion(keyId, hashB64)

    return { attestAssertion: assertion, attestKeyId: keyId }
  }
}
