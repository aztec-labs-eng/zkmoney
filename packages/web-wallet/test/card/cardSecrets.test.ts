import { webcrypto } from "node:crypto"
import { describe, expect, it } from "vitest"
import { createSecretsSession, groupPan } from "../../src/card/cardSecrets"

const b64 = (b: ArrayBuffer | Uint8Array) => Buffer.from(b as ArrayBuffer).toString("base64")

describe("card details session", () => {
  it("encrypts the session key to the provider and opens the provider's AES-GCM reply", async () => {
    const subtle = webcrypto.subtle
    const pair = await subtle.generateKey(
      { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-1" },
      true,
      ["encrypt", "decrypt"],
    )
    const spki = await subtle.exportKey("spki", pair.publicKey)
    const pem = `-----BEGIN PUBLIC KEY-----\n${b64(spki)}\n-----END PUBLIC KEY-----`
    const session = await createSecretsSession(pem, webcrypto as unknown as Crypto)

    // The provider side: decrypt the session id, then encrypt with that key.
    const keyHex = new TextDecoder().decode(
      await subtle.decrypt({ name: "RSA-OAEP" }, pair.privateKey, Buffer.from(session.sessionId, "base64")),
    )
    expect(keyHex).toMatch(/^[0-9a-f]{32}$/)
    const aes = await subtle.importKey("raw", Buffer.from(keyHex, "hex"), "AES-GCM", false, ["encrypt"])
    const iv = webcrypto.getRandomValues(new Uint8Array(12))
    const seal = async (text: string) =>
      b64(await subtle.encrypt({ name: "AES-GCM", iv }, aes, new TextEncoder().encode(text)))
    const secrets = await session.open({
      encryptedPan: await seal("4111111111111111"),
      encryptedCvc: await seal("123"),
      iv: b64(iv),
      expiryMonth: "08",
      expiryYear: "2029",
    })
    expect(secrets).toEqual({ pan: "4111111111111111", cvc: "123", expiryMonth: "08", expiryYear: "2029" })
  })

  it("uses a new session key each time", async () => {
    const subtle = webcrypto.subtle
    const pair = await subtle.generateKey(
      { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-1" },
      true,
      ["encrypt", "decrypt"],
    )
    const pem = `-----BEGIN PUBLIC KEY-----${b64(await subtle.exportKey("spki", pair.publicKey))}-----END PUBLIC KEY-----`
    const [a, b] = await Promise.all([
      createSecretsSession(pem, webcrypto as unknown as Crypto),
      createSecretsSession(pem, webcrypto as unknown as Crypto),
    ])
    expect(a.sessionId).not.toBe(b.sessionId)
  })

  it("groups a card number in fours", () => {
    expect(groupPan("4111111111111111")).toBe("4111 1111 1111 1111")
  })
})
