/**
 * The card number and security code, from the provider through the Card API: the provider
 * encrypts them to a session key that this page makes for one read, so the Card System never sees
 * them. The scheme is the provider's (Rain): the session id is a random 16-byte secret, encrypted
 * with the provider's RSA public key (RSA-OAEP, SHA-1), and each secret comes back as an
 * AES-128-GCM `{ iv, data }`, both base64, the tag at the end of `data`.
 *
 * Not checked against the live provider: the local stack's fake returns text, not ciphertext.
 */

export interface DetailsSession {
  /** What the Card API sends in the `SessionId` header. */
  sessionId: string
  /** Opens one `{ iv, data }` the provider returned. */
  open(secret: { iv: string; data: string }): Promise<string>
}

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
const base64 = (data: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(data instanceof Uint8Array ? data : data)))

/** A session for one read, bound to the provider's SPKI public key (base64). */
export async function openDetailsSession(providerKeyBase64: string): Promise<DetailsSession> {
  const secret = crypto.getRandomValues(new Uint8Array(16))
  const providerKey = await crypto.subtle.importKey(
    "spki",
    bytes(providerKeyBase64),
    { name: "RSA-OAEP", hash: "SHA-1" },
    false,
    ["encrypt"],
  )
  const sessionId = base64(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, providerKey, secret))
  const aes = await crypto.subtle.importKey("raw", secret, "AES-GCM", false, ["decrypt"])
  return {
    sessionId,
    async open({ iv, data }) {
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bytes(iv) },
        aes,
        bytes(data),
      )
      return new TextDecoder().decode(plain)
    },
  }
}

export interface CardSecrets {
  pan: string
  cvc: string
}

/** The provider's reply to a details read: each secret encrypted. */
export interface EncryptedDetails {
  encryptedPan: { iv: string; data: string }
  encryptedCvc: { iv: string; data: string }
}

export async function openDetails(
  session: DetailsSession,
  reply: EncryptedDetails,
): Promise<CardSecrets> {
  const [pan, cvc] = await Promise.all([
    session.open(reply.encryptedPan),
    session.open(reply.encryptedCvc),
  ])
  return { pan, cvc }
}

/** `1234567812345678` as `1234 5678 1234 5678`. */
export const groupedPan = (pan: string): string =>
  pan
    .replace(/\s+/g, "")
    .replace(/(.{4})/g, "$1 ")
    .trim()
