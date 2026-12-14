import { WalletError } from "@obsidion/core/errors"
import type { RevealedCard } from "./types.js"

/**
 * The card details reveal. The app makes an X25519 key pair per reveal and sends the public half.
 * The provider side encrypts the details to it, and the card-api relays the ciphertext only. The
 * private half never leaves this function's caller, so Labs never sees the details in plaintext.
 *
 * Ciphertext, base64: `serverPub(32) || iv(12) || aesGcm(plaintext || tag)`. The AES-256 key is
 * HKDF-SHA256 of the X25519 shared secret with the info string `zkmoney-card-reveal`. The
 * plaintext is JSON `{pan, expiry, cvv}`.
 */
const INFO = new TextEncoder().encode("zkmoney-card-reveal")

export interface RevealKey {
  /** Hex of the 32-byte raw public key, for the reveal request. */
  publicHex: string
  decrypt(ciphertextBase64: string): Promise<RevealedCard>
}

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const hex = (b: ArrayBuffer) =>
  Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("")

export async function newRevealKey(): Promise<RevealKey> {
  const pair = (await crypto.subtle.generateKey({ name: "X25519" }, false, [
    "deriveBits",
  ])) as CryptoKeyPair
  const publicHex = hex(await crypto.subtle.exportKey("raw", pair.publicKey))
  return {
    publicHex,
    async decrypt(ciphertextBase64) {
      try {
        const blob = b64(ciphertextBase64)
        const serverPub = await crypto.subtle.importKey(
          "raw",
          blob.slice(0, 32),
          { name: "X25519" },
          false,
          [],
        )
        const shared = await crypto.subtle.deriveBits(
          { name: "X25519", public: serverPub },
          pair.privateKey,
          256,
        )
        const hkdf = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"])
        const aes = await crypto.subtle.deriveKey(
          { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: INFO },
          hkdf,
          { name: "AES-GCM", length: 256 },
          false,
          ["decrypt"],
        )
        const plain = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: blob.slice(32, 44) },
          aes,
          blob.slice(44),
        )
        const card = JSON.parse(new TextDecoder().decode(plain)) as RevealedCard
        if (!card.pan || !card.cvv || !card.expiry) throw new Error("incomplete")
        return card
      } catch (cause) {
        throw new WalletError("card.revealFailed", undefined, { cause })
      }
    },
  }
}
