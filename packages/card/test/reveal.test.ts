import { describe, expect, it } from "vitest"
import { newRevealKey } from "../src/reveal"

const hexToBytes = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)))

/** The provider side of the reveal: encrypt `plain` to the app's public key. */
async function encryptTo(publicHex: string, plain: string): Promise<string> {
  const server = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair
  const clientPub = await crypto.subtle.importKey(
    "raw",
    hexToBytes(publicHex),
    { name: "X25519" },
    false,
    [],
  )
  const shared = await crypto.subtle.deriveBits(
    { name: "X25519", public: clientPub },
    server.privateKey,
    256,
  )
  const hkdf = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"])
  const aes = await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(),
      info: new TextEncoder().encode("zkmoney-card-reveal"),
    },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  )
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, new TextEncoder().encode(plain)),
  )
  const serverPub = new Uint8Array(await crypto.subtle.exportKey("raw", server.publicKey))
  const out = new Uint8Array(32 + 12 + ct.length)
  out.set(serverPub, 0)
  out.set(iv, 32)
  out.set(ct, 44)
  return btoa(String.fromCharCode(...out))
}

describe("card details reveal", () => {
  it("decrypts what the provider encrypted to the ephemeral key", async () => {
    const key = await newRevealKey()
    const blob = await encryptTo(
      key.publicHex,
      JSON.stringify({ pan: "4111111111111111", expiry: "12/29", cvv: "123" }),
    )
    expect(await key.decrypt(blob)).toEqual({
      pan: "4111111111111111",
      expiry: "12/29",
      cvv: "123",
    })
  })

  it("refuses a ciphertext made for another key", async () => {
    const key = await newRevealKey()
    const other = await newRevealKey()
    const blob = await encryptTo(
      other.publicHex,
      JSON.stringify({ pan: "1", expiry: "1", cvv: "1" }),
    )
    await expect(key.decrypt(blob)).rejects.toMatchObject({ code: "card.revealFailed" })
  })
})
