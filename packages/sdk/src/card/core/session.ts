// The session key of a card number reveal. The Card System passes it to the provider, and the provider encrypts the
// card number and CVC to it. Labs never sees the plaintext. The key and the plaintext stay in the wallet.
import type { CardSecretsAnswer } from "./types.js"

export type CardSecrets = { pan: string; cvc: string; expiry: string }

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

export type SessionKey = {
  /** What the Card System receives in `POST /v1/cards/:id/secrets`. */
  sessionKey: string
  open(answer: CardSecretsAnswer): Promise<CardSecrets>
}

/**
 * A fresh AES-128 key for one reveal. With `providerPublicKey` (SPKI, base64) the key goes to the provider
 * encrypted with RSA-OAEP, as the provider's session protocol asks. With none, as in the test environment against
 * the provider simulator, the wallet sends the key base64-encoded.
 */
export async function openSession(providerPublicKey?: string): Promise<SessionKey> {
  const raw = crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"])
  let sessionKey = toBase64(raw)
  if (providerPublicKey) {
    const pub = await crypto.subtle.importKey(
      "spki",
      fromBase64(providerPublicKey),
      { name: "RSA-OAEP", hash: "SHA-1" },
      false,
      ["encrypt"],
    )
    sessionKey = toBase64(
      new Uint8Array(
        await crypto.subtle.encrypt(
          "RSA-OAEP",
          pub,
          new TextEncoder().encode(
            Array.from(raw, (b) => b.toString(16).padStart(2, "0")).join(""),
          ),
        ),
      ),
    )
  }
  const decrypt = async (text: string, iv: string) =>
    new TextDecoder().decode(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv) }, key, fromBase64(text)),
    )
  return {
    sessionKey,
    async open(answer) {
      return {
        pan: await decrypt(answer.encryptedPan, answer.iv),
        cvc: await decrypt(answer.encryptedCvc, answer.iv),
        expiry: answer.expiry,
      }
    },
  }
}
