/**
 * AppAttestVerifier — Verifies Apple App Attest assertions.
 *
 * Assertion format (CBOR):
 *   { signature: Uint8Array, authenticatorData: Uint8Array }
 *
 * authenticatorData layout:
 *   [0..31]  rpIdHash    (SHA-256 of the relying party ID)
 *   [32]     flags
 *   [33..36] counter     (big-endian uint32)
 *
 * Verification:
 *   1. CBOR-decode the base64 assertion
 *   2. Parse authenticatorData → extract counter
 *   3. Compute nonce = SHA-256(authenticatorData || clientDataHash)
 *   4. Verify P256 signature over nonce using stored public key
 *   5. Validate counter > stored counter, update store
 */

import { createHash } from "node:crypto"
import { decode } from "cbor-x"
import { p256 } from "@noble/curves/p256"
import type { AppAttestStore } from "../stores/AppAttestStore.js"

export class AppAttestVerifier {
  private testMode: boolean
  private store: AppAttestStore | null

  constructor(testMode: boolean = false, store: AppAttestStore | null = null) {
    this.testMode = testMode
    this.store = store
  }

  async verifyAssertion(
    assertion: string,
    clientDataHash: string,
    keyId: string,
  ): Promise<boolean> {
    if (this.testMode) {
      return true
    }

    if (!this.store) {
      console.error("[AppAttestVerifier] No AppAttestStore configured")
      return false
    }

    // 1. Look up stored record for this keyId
    const record = this.store.getByKeyId(keyId)
    if (!record) {
      console.error(`[AppAttestVerifier] Unknown keyId: ${keyId}`)
      return false
    }

    try {
      // 2. CBOR-decode the base64 assertion
      const assertionBuf = Buffer.from(assertion, "base64")
      const decoded = decode(assertionBuf)
      const authenticatorData: Uint8Array = decoded.authenticatorData ?? decoded[1]
      const signature: Uint8Array = decoded.signature ?? decoded[2]

      if (!authenticatorData || !signature) {
        console.error("[AppAttestVerifier] Missing authenticatorData or signature in assertion")
        return false
      }

      // 3. Parse counter from authenticatorData (bytes 33-36, big-endian uint32)
      if (authenticatorData.length < 37) {
        console.error("[AppAttestVerifier] authenticatorData too short")
        return false
      }
      const counterView = new DataView(authenticatorData.buffer, authenticatorData.byteOffset + 33, 4)
      const counter = counterView.getUint32(0, false) // big-endian

      // 4. Validate counter increment
      if (counter <= record.counter) {
        console.error(
          `[AppAttestVerifier] Counter replay: got ${counter}, stored ${record.counter}`,
        )
        return false
      }

      // 5. Compute nonce = SHA-256(authenticatorData || clientDataHash)
      const clientDataHashBuf = Buffer.from(clientDataHash, "hex")
      const nonceInput = Buffer.concat([Buffer.from(authenticatorData), clientDataHashBuf])
      const nonce = createHash("sha256").update(nonceInput).digest()

      // 6. Verify P256 signature over nonce
      // Apple uses DER-encoded ECDSA signatures
      const publicKeyHex = record.publicKey.startsWith("0x")
        ? record.publicKey.slice(2)
        : record.publicKey
      const publicKeyBytes = Buffer.from(publicKeyHex, "hex")
      const valid = p256.verify(signature, nonce, publicKeyBytes)

      if (!valid) {
        console.error("[AppAttestVerifier] Signature verification failed")
        return false
      }

      // 7. Update stored counter
      this.store.updateCounter(keyId, counter)

      return true
    } catch (err) {
      console.error("[AppAttestVerifier] Verification error:", err)
      return false
    }
  }

  isEnabled(): boolean {
    return !this.testMode
  }
}
