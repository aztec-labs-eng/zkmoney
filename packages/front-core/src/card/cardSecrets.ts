// Card details. The app makes a session key, the provider encrypts the card data to it, and only the app
// decrypts. No Card System service sees the card number. The scheme is the provider's (Rain): AES-128-GCM
// with a 16-byte secret, and a session id that carries the secret encrypted to the provider's RSA key.
// Not yet checked against the real provider: the simulator returns placeholder ciphertext.

export interface DetailsSession {
  /** Goes to `POST /card/secrets`. */
  sessionId: string
  /** Decrypts one `{iv, data}` field (base64) of the reply. */
  decrypt(field: string): Promise<string>
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"))

function pemToDer(pem: string): Uint8Array {
  return unb64(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""))
}

/**
 * @param provider the provider's RSA key (SPKI PEM). `insecureDev` sends the raw secret as the session id,
 * which lets the Card System read the card data. Use it only against the simulator.
 */
export async function createDetailsSession(
  provider: { publicKeyPem: string } | { insecureDev: true },
): Promise<DetailsSession> {
  const providerPublicKeyPem = "publicKeyPem" in provider ? provider.publicKeyPem : undefined
  const { subtle } = globalThis.crypto
  const secret = globalThis.crypto.getRandomValues(new Uint8Array(16))
  const secretB64 = b64(secret)
  let sessionId = secretB64
  if (providerPublicKeyPem !== undefined) {
    const key = await subtle.importKey(
      "spki",
      pemToDer(providerPublicKeyPem) as BufferSource,
      { name: "RSA-OAEP", hash: "SHA-1" },
      false,
      ["encrypt"],
    )
    sessionId = b64(
      new Uint8Array(
        await subtle.encrypt({ name: "RSA-OAEP" }, key, new TextEncoder().encode(secretB64)),
      ),
    )
  }
  const aes = await subtle.importKey("raw", secret as BufferSource, "AES-GCM", false, ["decrypt"])
  return {
    sessionId,
    async decrypt(field) {
      const { iv, data } = JSON.parse(field) as { iv: string; data: string }
      const plain = await subtle.decrypt(
        { name: "AES-GCM", iv: unb64(iv) as BufferSource },
        aes,
        unb64(data) as BufferSource,
      )
      return new TextDecoder().decode(plain)
    },
  }
}
