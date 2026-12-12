/**
 * Card details that the Card API cannot read (UFR 4-5, design §4.8). The wallet makes an AES-GCM key and encrypts it
 * to the provider's RSA key (RSA-OAEP, SHA-256). The provider answers with the card number and CVC encrypted under
 * that key. The wallet decrypts them on the device. The plaintext and the key never leave it.
 */
import type { CardDetailsResponse, EncryptedValue } from "./cardTypes"

/** The AES key length in bits. The provider's session secret is a 128-bit key. */
export const CARD_DETAILS_AES_BITS = 128

const b64 = {
  encode(bytes: ArrayBuffer | Uint8Array): string {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
    let text = ""
    for (const byte of view) text += String.fromCharCode(byte)
    return btoa(text)
  },
  decode(text: string): Uint8Array<ArrayBuffer> {
    const raw = atob(text)
    const out = new Uint8Array(new ArrayBuffer(raw.length))
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
    return out
  },
}

/** The DER bytes of an RSA public key given as PEM, or as bare base64 of the SPKI DER. */
function spkiBytes(key: string): Uint8Array<ArrayBuffer> {
  return b64.decode(key.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, "").replace(/\s+/g, ""))
}

export interface CardDetailsRequestKey {
  /** What the request carries: the AES key, encrypted to the provider. */
  encryptedKey: string
  /** The AES key itself. It stays on the device. */
  key: CryptoKey
}

/** Makes a fresh AES-GCM key and encrypts it to the provider's SPKI public key (base64). */
export async function makeCardDetailsRequest(
  providerPublicKey: string,
  subtle: SubtleCrypto = crypto.subtle,
): Promise<CardDetailsRequestKey> {
  const rsa = await subtle.importKey(
    "spki",
    spkiBytes(providerPublicKey),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  )
  const key = await subtle.generateKey({ name: "AES-GCM", length: CARD_DETAILS_AES_BITS }, true, [
    "decrypt",
  ])
  const raw = await subtle.exportKey("raw", key)
  const encrypted = await subtle.encrypt({ name: "RSA-OAEP" }, rsa, raw)
  return { encryptedKey: b64.encode(encrypted), key }
}

async function decryptValue(
  subtle: SubtleCrypto,
  key: CryptoKey,
  value: EncryptedValue,
): Promise<string> {
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv: b64.decode(value.iv) },
    key,
    b64.decode(value.data),
  )
  return new TextDecoder().decode(plain)
}

export interface CardDetails {
  number: string
  cvc: string
  expiryMonth: number
  expiryYear: number
}

/** Decrypts the provider's answer on the device. A wrong key or a changed ciphertext throws. */
export async function decryptCardDetails(
  response: CardDetailsResponse,
  key: CryptoKey,
  subtle: SubtleCrypto = crypto.subtle,
): Promise<CardDetails> {
  const [number, cvc] = await Promise.all([
    decryptValue(subtle, key, response.encryptedPan),
    decryptValue(subtle, key, response.encryptedCvc),
  ])
  return {
    number,
    cvc,
    expiryMonth: Number(response.expiryMonth),
    expiryYear: Number(response.expiryYear),
  }
}

/** Encrypts `bytes` to an SPKI RSA-OAEP key (base64): the Vault secret key for the Vault Manager. */
export async function encryptToServiceKey(
  publicKey: string,
  bytes: Uint8Array<ArrayBuffer>,
  subtle: SubtleCrypto = crypto.subtle,
): Promise<string> {
  const rsa = await subtle.importKey(
    "spki",
    spkiBytes(publicKey),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  )
  return b64.encode(await subtle.encrypt({ name: "RSA-OAEP" }, rsa, bytes))
}
