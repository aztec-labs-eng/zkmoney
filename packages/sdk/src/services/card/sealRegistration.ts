/** Ported from @zkmoney-card/vault-client (sealed.ts); the two must stay byte-compatible. */
// Seals the Vault registration for the Vault Manager: RSA-OAEP (SHA-256) wraps an AES-256-GCM key. WebCrypto only, so
// the wallet and the services use the same code. The Card API stores the sealed bytes and cannot open them (D-10).
const subtle = globalThis.crypto.subtle

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
const fromHex = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (b) => Number.parseInt(b, 16))
const fromB64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

/** `publicKey` is the base64 SPKI of the Vault Manager's RSA key. Returns hex. */
export async function seal(publicKey: string, plaintext: string): Promise<string> {
  const rsa = await subtle.importKey(
    "spki",
    fromB64(publicKey),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  )
  const aes = await subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"])
  const raw = new Uint8Array(await subtle.exportKey("raw", aes))
  const wrapped = new Uint8Array(await subtle.encrypt({ name: "RSA-OAEP" }, rsa, raw))
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const data = new Uint8Array(
    await subtle.encrypt({ name: "AES-GCM", iv }, aes, new TextEncoder().encode(plaintext)),
  )
  const out = new Uint8Array(2 + wrapped.length + 12 + data.length)
  out[0] = wrapped.length >> 8
  out[1] = wrapped.length & 0xff
  out.set(wrapped, 2)
  out.set(iv, 2 + wrapped.length)
  out.set(data, 14 + wrapped.length)
  return toHex(out)
}

/** `privateKey` is the base64 PKCS#8 of the Vault Manager's RSA key. */
export async function open(privateKey: string, sealedHex: string): Promise<string> {
  const bytes = fromHex(sealedHex)
  const length = (bytes[0] << 8) | bytes[1]
  const rsa = await subtle.importKey(
    "pkcs8",
    fromB64(privateKey),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["decrypt"],
  )
  const raw = new Uint8Array(
    await subtle.decrypt({ name: "RSA-OAEP" }, rsa, bytes.slice(2, 2 + length)),
  )
  const aes = await subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"])
  const iv = bytes.slice(2 + length, 14 + length)
  const data = await subtle.decrypt({ name: "AES-GCM", iv }, aes, bytes.slice(14 + length))
  return new TextDecoder().decode(data)
}

/** A new RSA key pair for the Vault Manager, as base64 SPKI and PKCS#8. */
export async function newSealingKeys(): Promise<{
  publicKey: string
  privateKey: string
}> {
  const pair = await subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 3072,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["encrypt", "decrypt"],
  )
  return {
    publicKey: toB64(new Uint8Array(await subtle.exportKey("spki", pair.publicKey))),
    privateKey: toB64(new Uint8Array(await subtle.exportKey("pkcs8", pair.privateKey))),
  }
}
