/**
 * Card details reach the app encrypted to a session secret that only the app and the provider
 * know, so the Card API never sees the card number. The app sends the secret, RSA-OAEP(SHA-256)
 * encrypted to the provider's public key. The provider answers with AES-256-GCM, tag appended.
 * Web Crypto only: it runs in the browser and in node.
 */

export interface EncryptedCardDetails {
  encrypted: string
  iv: string
}

export interface CardDetails {
  pan: string
  cvv: string
  expiry: string
}

export interface CardDetailsSession {
  /** The 32-byte AES key. It stays in the app. */
  secret: Uint8Array
  /** The secret, RSA-OAEP encrypted, base64: the `sessionKey` query value. */
  sessionKey: string
}

const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

/** `publicKeySpkiBase64` is the provider's RSA public key, SPKI DER, base64 (a PEM body). */
export async function openCardDetailsSession(
  publicKeySpkiBase64: string,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
  random: (n: number) => Uint8Array = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)),
): Promise<CardDetailsSession> {
  const key = await subtle.importKey(
    "spki",
    fromBase64(publicKeySpkiBase64.replace(/-----[A-Z ]+-----|\s/g, "")),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  )
  const secret = random(32)
  const sessionKey = new Uint8Array(await subtle.encrypt({ name: "RSA-OAEP" }, key, secret))
  return { secret, sessionKey: toBase64(sessionKey) }
}

export async function decryptCardDetails(
  secret: Uint8Array,
  reply: EncryptedCardDetails,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
): Promise<CardDetails> {
  const key = await subtle.importKey("raw", secret, "AES-GCM", false, ["decrypt"])
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(reply.iv) },
    key,
    fromBase64(reply.encrypted),
  )
  return JSON.parse(new TextDecoder().decode(plain)) as CardDetails
}
