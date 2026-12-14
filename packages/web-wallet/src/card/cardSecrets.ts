/**
 * Card number, expiry and CVV through the provider's encrypted session. The browser makes a random
 * 128-bit session key and encrypts it to the provider's public key (RSA-OAEP, SHA-1, as Rain
 * documents). The Card API passes the session id to the provider and returns the provider's
 * AES-128-GCM reply untouched. Only this module holds the session key, so the Card System never
 * sees the card number, in the clear or in a form it can decrypt.
 */
import type { CardSecretsReply } from "./cardApi"

export interface CardSecrets {
  pan: string
  cvc: string
  expiryMonth: string
  expiryYear: string
}

export interface SecretsSession {
  sessionId: string
  open(reply: CardSecretsReply): Promise<CardSecrets>
}

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes))
const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")

/** The provider's public key as a PEM `PUBLIC KEY` (SPKI) block. */
async function importProviderKey(pem: string, subtle: SubtleCrypto): Promise<CryptoKey> {
  const body = pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "")
  return subtle.importKey("spki", fromBase64(body), { name: "RSA-OAEP", hash: "SHA-1" }, false, [
    "encrypt",
  ])
}

export async function createSecretsSession(
  providerPublicKeyPem: string,
  crypto: Crypto = globalThis.crypto,
): Promise<SecretsSession> {
  const secret = crypto.getRandomValues(new Uint8Array(16))
  const providerKey = await importProviderKey(providerPublicKeyPem, crypto.subtle)
  const sealed = await crypto.subtle.encrypt(
    { name: "RSA-OAEP" },
    providerKey,
    new TextEncoder().encode(toHex(secret)),
  )
  const aesKey = await crypto.subtle.importKey("raw", secret, { name: "AES-GCM" }, false, [
    "decrypt",
  ])
  const decrypt = async (data: string, iv: string): Promise<string> =>
    new TextDecoder().decode(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: fromBase64(iv) },
        aesKey,
        fromBase64(data),
      ),
    )
  return {
    sessionId: toBase64(new Uint8Array(sealed)),
    open: async (reply) => ({
      pan: await decrypt(reply.encryptedPan, reply.iv),
      cvc: await decrypt(reply.encryptedCvc, reply.iv),
      expiryMonth: reply.expiryMonth,
      expiryYear: reply.expiryYear,
    }),
  }
}

/** `4111 1111 1111 1111`: groups of four. */
export const groupPan = (pan: string): string =>
  pan
    .replace(/\s+/g, "")
    .replace(/(.{4})/g, "$1 ")
    .trim()
