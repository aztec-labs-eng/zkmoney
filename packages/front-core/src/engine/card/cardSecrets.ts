/**
 * The card number reaches the browser through the Card API's encrypted proxy. The browser makes a session key, and
 * encrypts it to the provider's public key. The Card API forwards that ciphertext to the provider, and it returns the
 * provider's answer unread. Only the browser holds the session key, so the Card API never sees the plain number.
 *
 * The scheme is the provider's (Rain's card secrets): the session id is the base64 of the 16-byte session key, encrypted
 * with RSA-OAEP (SHA-512, as the provider simulator reads it) to the provider's public key. The card number and the CVC come back as AES-128-GCM
 * ciphertexts (base64 iv, base64 data with the 16-byte tag at its end) under that key.
 */
import type { CardSecrets } from "./cardService"

export interface SessionKey {
  /** What the Card API forwards. */
  sessionId: string
  /** Decrypts the provider's answer. */
  decrypt(
    secrets: Pick<CardSecrets, "encryptedPan" | "encryptedCvc">,
  ): Promise<{ pan: string; cvc: string }>
}

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

function pemToDer(pem: string): Uint8Array {
  return fromBase64(pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, ""))
}

/** Makes a session key and encrypts it to the provider's public key (PEM, SPKI). */
export async function makeSessionKey(
  providerPublicKeyPem: string,
  crypto: Crypto = globalThis.crypto,
): Promise<SessionKey> {
  const raw = crypto.getRandomValues(new Uint8Array(16))
  const publicKey = await crypto.subtle.importKey(
    "spki",
    pemToDer(providerPublicKeyPem),
    { name: "RSA-OAEP", hash: "SHA-512" },
    false,
    ["encrypt"],
  )
  const secretText = new TextEncoder().encode(toBase64(raw))
  const sessionId = toBase64(
    new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, publicKey, secretText)),
  )
  const key = await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["decrypt"])
  const open = async (box: { iv: string; data: string }) =>
    new TextDecoder().decode(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: fromBase64(box.iv), tagLength: 128 },
        key,
        fromBase64(box.data),
      ),
    )
  return {
    sessionId,
    decrypt: async (secrets) => ({
      pan: await open(secrets.encryptedPan),
      cvc: await open(secrets.encryptedCvc),
    }),
  }
}
